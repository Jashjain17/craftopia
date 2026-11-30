import { ApiError } from "./errors.js";
import { base64UrlDecode, decodeJwtPart } from "./util.js";

// Firebase App Check tokens are RS256 JWTs issued by Google. Verify them
// locally against Google's JWKS, exactly like the Admin SDK does:
// https://github.com/firebase/firebase-admin-node/blob/main/src/app-check/token-verifier.ts
const APP_CHECK_JWKS_URL = "https://firebaseappcheck.googleapis.com/v1/jwks";
const APP_CHECK_ISSUER = "https://firebaseappcheck.googleapis.com/";

let jwksCache = null;
const keyCache = new Map();

export function resetAppCheckCaches() {
  jwksCache = null;
  keyCache.clear();
}

function invalid() {
  return new ApiError(
    401,
    "app_check_invalid",
    "App verification failed. Reload the page and try again."
  );
}

function unavailable() {
  return new ApiError(
    503,
    "app_check_unavailable",
    "Could not verify this app right now. Try again."
  );
}

async function getJwks(fetchFn, nowMs) {
  if (jwksCache && jwksCache.expiresAt > nowMs) return jwksCache.keys;

  let response;
  try {
    response = await fetchFn(APP_CHECK_JWKS_URL, { headers: { Accept: "application/json" } });
  } catch {
    throw unavailable();
  }

  if (!response.ok) throw unavailable();

  let data;
  try {
    data = await response.json();
  } catch {
    throw unavailable();
  }
  if (!Array.isArray(data.keys)) throw unavailable();

  const maxAgeMatch = /max-age=(\d+)/i.exec(response.headers.get("cache-control") || "");
  const maxAgeSeconds = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
  jwksCache = {
    keys: data.keys,
    expiresAt: nowMs + Math.max(60, maxAgeSeconds) * 1000,
  };
  keyCache.clear();
  return jwksCache.keys;
}

async function getVerificationKey(jwk) {
  if (keyCache.has(jwk.kid)) return keyCache.get(jwk.kid);

  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );
  keyCache.set(jwk.kid, key);
  return key;
}

function expectedAudiences(env) {
  const audiences = new Set([`projects/${env.FIREBASE_PROJECT_ID}`]);

  // App Check tokens are documented with the project number in `aud`; the
  // Admin SDK compares against the project ID. Accept either.
  if (env.FIREBASE_PROJECT_NUMBER) {
    audiences.add(`projects/${env.FIREBASE_PROJECT_NUMBER}`);
  }
  if (env.FIREBASE_APP_ID) {
    const projectNumber = String(env.FIREBASE_APP_ID).split(":")[1];
    if (projectNumber) audiences.add(`projects/${projectNumber}`);
  }

  return audiences;
}

export async function verifyAppCheckToken(token, env, deps = {}) {
  const projectId = env.FIREBASE_PROJECT_ID;
  if (!projectId) {
    throw new ApiError(500, "server_not_configured", "App Check is not configured.");
  }
  if (String(env.APP_CHECK_ENABLED || "").toLowerCase() !== "true") {
    // Verification is only reached when enforcement is on, but keep the guard
    // so a mis-wired call can never fail open.
    throw new ApiError(500, "server_not_configured", "App Check enforcement is disabled.");
  }

  const nowMs = deps.now ? deps.now() : Date.now();
  const nowSeconds = Math.floor(nowMs / 1000);

  if (typeof token !== "string" || !token) throw invalid();

  const parts = token.split(".");
  if (parts.length !== 3) throw invalid();

  let header;
  let payload;
  try {
    header = decodeJwtPart(parts[0]);
    payload = decodeJwtPart(parts[1]);
  } catch {
    throw invalid();
  }

  if (header.alg !== "RS256" || typeof header.kid !== "string") throw invalid();

  const audiences = expectedAudiences(env);
  const tokenAudiences = Array.isArray(payload.aud)
    ? payload.aud
    : typeof payload.aud === "string"
      ? [payload.aud]
      : [];

  if (!tokenAudiences.some((audience) => audiences.has(audience))) throw invalid();
  if (typeof payload.iss !== "string" || !payload.iss.startsWith(APP_CHECK_ISSUER)) throw invalid();
  if (typeof payload.sub !== "string" || !payload.sub) throw invalid();
  if (env.FIREBASE_APP_ID && payload.sub !== env.FIREBASE_APP_ID) throw invalid();
  if (typeof payload.exp !== "number" || payload.exp <= nowSeconds - 60) throw invalid();
  if (typeof payload.iat === "number" && payload.iat > nowSeconds + 60) throw invalid();

  const keys = await getJwks(deps.fetch || fetch, nowMs);
  const jwk = keys.find((key) => key.kid === header.kid);
  if (!jwk) throw invalid();

  let valid = false;
  try {
    const key = await getVerificationKey(jwk);
    valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      base64UrlDecode(parts[2]),
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
    );
  } catch {
    throw invalid();
  }

  if (!valid) throw invalid();

  return { appId: payload.sub, audiences: tokenAudiences };
}
