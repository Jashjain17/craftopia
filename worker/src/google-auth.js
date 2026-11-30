import { ApiError } from "./errors.js";
import { base64UrlEncode } from "./util.js";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/datastore";

let tokenCache = { token: "", expiresAt: 0 };
let privateKeyCache = null;
let privateKeyId = "";

export function resetGoogleAuthCache() {
  tokenCache = { token: "", expiresAt: 0 };
  privateKeyCache = null;
  privateKeyId = "";
}

export function getServiceAccount(env) {
  const raw = env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) {
    throw new ApiError(500, "server_not_configured", "Firestore credentials are not configured.");
  }

  let account;
  try {
    account = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    throw new ApiError(500, "server_not_configured", "Firestore credentials are invalid.");
  }

  if (
    !account ||
    typeof account.client_email !== "string" ||
    typeof account.private_key !== "string" ||
    !account.client_email ||
    !account.private_key
  ) {
    throw new ApiError(500, "server_not_configured", "Firestore credentials are invalid.");
  }

  return account;
}

async function getPrivateKey(pem) {
  if (privateKeyCache && privateKeyId === pem) return privateKeyCache;

  const clean = pem
    .replace(/\\n/g, "\n")
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");

  let der;
  try {
    der = Uint8Array.from(atob(clean), (char) => char.charCodeAt(0));
  } catch {
    throw new ApiError(500, "server_not_configured", "Firestore credentials are invalid.");
  }

  try {
    privateKeyCache = await crypto.subtle.importKey(
      "pkcs8",
      der,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"]
    );
    privateKeyId = pem;
    return privateKeyCache;
  } catch {
    throw new ApiError(500, "server_not_configured", "Firestore credentials are invalid.");
  }
}

export async function createServiceAccountAssertion(account, nowMs = Date.now()) {
  const iat = Math.floor(nowMs / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64UrlEncode(
    JSON.stringify({
      iss: account.client_email,
      scope: SCOPE,
      aud: account.token_uri || TOKEN_URL,
      iat,
      exp: iat + 3600,
    })
  );
  const unsigned = `${header}.${claims}`;
  const key = await getPrivateKey(account.private_key);
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(unsigned)
  );

  return `${unsigned}.${base64UrlEncode(new Uint8Array(signature))}`;
}

export async function getGoogleAccessToken(env, deps = {}) {
  const nowMs = deps.now ? deps.now() : Date.now();
  if (tokenCache.token && tokenCache.expiresAt > nowMs + 60_000) return tokenCache.token;

  const fetchFn = deps.fetch || fetch;
  const account = getServiceAccount(env);
  const assertion = await createServiceAccountAssertion(account, nowMs);

  let response;
  try {
    response = await fetchFn(account.token_uri || TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }).toString(),
    });
  } catch {
    throw new ApiError(503, "firestore_auth_failed", "Could not reach Firestore.");
  }

  if (!response.ok) {
    throw new ApiError(503, "firestore_auth_failed", "Could not authenticate with Firestore.");
  }

  const data = await response.json();
  if (typeof data.access_token !== "string" || !data.access_token) {
    throw new ApiError(503, "firestore_auth_failed", "Could not authenticate with Firestore.");
  }

  const expiresIn = Number(data.expires_in) || 3600;
  tokenCache = {
    token: data.access_token,
    expiresAt: nowMs + Math.max(60, expiresIn) * 1000,
  };

  return tokenCache.token;
}
