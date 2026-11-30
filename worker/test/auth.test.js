import test from "node:test";
import assert from "node:assert/strict";
import {
  resetTokenCaches,
  verifyFirebaseIdToken,
} from "../src/firebase-token.js";
import {
  PROJECT_ID,
  NOW_MS,
  createFirebaseTestKeys,
  createFirebaseToken,
  fetchJwks,
} from "./helpers.js";

test("verifies a valid Firebase ID token", async () => {
  resetTokenCaches();
  const keys = createFirebaseTestKeys();
  const token = createFirebaseToken({ privateKey: keys.privateKey });

  const user = await verifyFirebaseIdToken(token, PROJECT_ID, {
    fetch: fetchJwks(keys.jwk),
    now: () => NOW_MS,
  });

  assert.equal(user.uid, "user-1");
  assert.equal(user.email, "user@example.com");
});

test("rejects a token with a bad signature", async () => {
  resetTokenCaches();
  const keys = createFirebaseTestKeys();
  const otherKeys = createFirebaseTestKeys();
  const token = createFirebaseToken({ privateKey: otherKeys.privateKey });

  await assert.rejects(
    () =>
      verifyFirebaseIdToken(token, PROJECT_ID, {
        fetch: fetchJwks(keys.jwk),
        now: () => NOW_MS,
      }),
    (error) => error.status === 401
  );
});

test("rejects an expired token", async () => {
  resetTokenCaches();
  const keys = createFirebaseTestKeys();
  const nowSeconds = Math.floor(NOW_MS / 1000);
  const token = createFirebaseToken({
    privateKey: keys.privateKey,
    overrides: { iat: nowSeconds - 7200, exp: nowSeconds - 3600 },
  });

  await assert.rejects(
    () =>
      verifyFirebaseIdToken(token, PROJECT_ID, {
        fetch: fetchJwks(keys.jwk),
        now: () => NOW_MS,
      }),
    (error) => error.status === 401
  );
});

test("rejects a token for another project/audience", async () => {
  resetTokenCaches();
  const keys = createFirebaseTestKeys();
  const token = createFirebaseToken({
    privateKey: keys.privateKey,
    overrides: { aud: "someone-else", iss: "https://securetoken.google.com/someone-else" },
  });

  await assert.rejects(
    () =>
      verifyFirebaseIdToken(token, PROJECT_ID, {
        fetch: fetchJwks(keys.jwk),
        now: () => NOW_MS,
      }),
    (error) => error.status === 401
  );
});
