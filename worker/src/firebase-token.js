import { ApiError } from "./errors.js";
import { base64UrlDecode, decodeJwtPart } from "./util.js";

const JWKS_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

let jwksCache = null;
const keyCache = new Map();

export function resetTokenCaches() {
  jwksCache = null;
  keyCache.clear();
}

function unauthorized(message = "Please sign in again.") {
  return new ApiError(401, "unauthenticated", message);
}

async function getJwks(fetchFn, nowMs) {
  if (jwksCache && jwksCache.expiresAt > nowMs) return jwksCache.keys;

  let response;
  try {
    response = await fetchFn(JWKS_URL, { headers: { Accept: "application/json" } });
  } catch {
    throw new ApiError(503, "auth_unavailable", "Could not verify your session. Try again.");
  }

  if (!response.ok) {
    throw new ApiError(503, "auth_unavailable", "Could not verify your session. Try again.");
  }

  const data = await response.json();
  if (!Array.isArray(data.keys)) {
    throw new ApiError(503, "auth_unavailable", "Could not verify your session. Try again.");
  }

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

export async function verifyFirebaseIdToken(token, projectId, deps = {}) {
  const fetchFn = deps.fetch || fetch;
  const nowMs = deps.now ? deps.now() : Date.now();
  const nowSeconds = Math.floor(nowMs / 1000);

  if (!projectId) throw new ApiError(500, "server_not_configured", "Auth is not configured.");
  if (typeof token !== "string" || !token) throw unauthorized();

  const parts = token.split(".");
  if (parts.length !== 3) throw unauthorized();

  let header;
  let payload;
  try {
    header = decodeJwtPart(parts[0]);
    payload = decodeJwtPart(parts[1]);
  } catch {
    throw unauthorized();
  }

  if (header.alg !== "RS256" || typeof header.kid !== "string") throw unauthorized();

  const keys = await getJwks(fetchFn, nowMs);
  const jwk = keys.find((key) => key.kid === header.kid);
  if (!jwk) throw unauthorized();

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
    throw unauthorized();
  }

  if (!valid) throw unauthorized();

  if (
    typeof payload.sub !== "string" ||
    !payload.sub ||
    payload.aud !== projectId ||
    payload.iss !== `https://securetoken.google.com/${projectId}` ||
    typeof payload.exp !== "number" ||
    payload.exp <= nowSeconds - 60 ||
    typeof payload.iat !== "number" ||
    payload.iat > nowSeconds + 60
  ) {
    throw unauthorized();
  }

  return {
    uid: payload.sub,
    email: typeof payload.email === "string" ? payload.email : "",
    name: typeof payload.name === "string" ? payload.name : "",
  };
}
