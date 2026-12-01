import test from "node:test";
import assert from "node:assert/strict";
import { handleRequest, resetRateLimits } from "../src/index.js";
import { resetAppCheckCaches, verifyAppCheckToken } from "../src/app-check.js";
import {
  APP_ID,
  PROJECT_ID,
  NOW_MS,
  createAppCheckTestKeys,
  createAppCheckToken,
  createFakeStore,
  fetchAppCheckJwks,
  makeProduct,
  makeUser,
} from "./helpers.js";

const keys = createAppCheckTestKeys();
const user = makeUser();

const enforcedEnv = {
  FIREBASE_PROJECT_ID: PROJECT_ID,
  FIREBASE_APP_ID: APP_ID,
  APP_CHECK_ENABLED: "true",
};

function depsFor(store) {
  return {
    store,
    now: () => NOW_MS,
    fetch: fetchAppCheckJwks(keys.jwk),
    verifyToken: async () => user,
  };
}

function request(path, { method = "GET", appCheck } = {}) {
  const headers = { Authorization: "Bearer test-token" };
  if (appCheck) headers["X-Firebase-AppCheck"] = appCheck;
  return new Request(`https://craftopia-api.test${path}`, { method, headers });
}

test("verifies a valid App Check token", async () => {
  resetAppCheckCaches();
  const token = createAppCheckToken({ privateKey: keys.privateKey });

  const result = await verifyAppCheckToken(token, enforcedEnv, depsFor(null));

  assert.equal(result.appId, APP_ID);
});

test("rejects an App Check token for another project", async () => {
  resetAppCheckCaches();
  const token = createAppCheckToken({
    privateKey: keys.privateKey,
    overrides: { aud: ["projects/some-other-project"] },
  });

  await assert.rejects(
    () => verifyAppCheckToken(token, enforcedEnv, depsFor(null)),
    (error) => error.status === 401 && error.code === "app_check_invalid"
  );
});

test("rejects an expired App Check token", async () => {
  resetAppCheckCaches();
  const token = createAppCheckToken({
    privateKey: keys.privateKey,
    overrides: { exp: Math.floor(NOW_MS / 1000) - 600, iat: Math.floor(NOW_MS / 1000) - 3600 },
  });

  await assert.rejects(
    () => verifyAppCheckToken(token, enforcedEnv, depsFor(null)),
    (error) => error.status === 401
  );
});

test("rejects an App Check token signed by an unknown key", async () => {
  resetAppCheckCaches();
  const otherKeys = createAppCheckTestKeys();
  const token = createAppCheckToken({ privateKey: otherKeys.privateKey });

  await assert.rejects(
    () => verifyAppCheckToken(token, enforcedEnv, depsFor(null)),
    (error) => error.status === 401
  );
});

test("rejects an App Check token minted for a different app id", async () => {
  resetAppCheckCaches();
  const token = createAppCheckToken({
    privateKey: keys.privateKey,
    overrides: { sub: "1:999999999:web:someone-else" },
  });

  await assert.rejects(
    () => verifyAppCheckToken(token, enforcedEnv, depsFor(null)),
    (error) => error.status === 401
  );
});

test("requires an App Check header on API routes when enforcement is on", async () => {
  resetRateLimits();
  resetAppCheckCaches();
  const store = createFakeStore({ products: [makeProduct()] });

  const response = await handleRequest(request("/orders"), enforcedEnv, depsFor(store));

  assert.equal(response.status, 401);
  const body = await response.json();
  assert.equal(body.error.code, "app_check_required");
});

test("accepts a verified App Check token on API routes", async () => {
  resetRateLimits();
  resetAppCheckCaches();
  const store = createFakeStore({ products: [makeProduct()], orders: [] });
  const token = createAppCheckToken({ privateKey: keys.privateKey });

  const response = await handleRequest(
    request("/orders", { appCheck: token }),
    enforcedEnv,
    depsFor(store)
  );

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.orders, []);
});

test("does not require App Check when enforcement is off", async () => {
  resetRateLimits();
  const store = createFakeStore({ products: [makeProduct()], orders: [] });
  const env = { FIREBASE_PROJECT_ID: PROJECT_ID };

  const response = await handleRequest(request("/orders"), env, depsFor(store));

  assert.equal(response.status, 200);
});

test("health reports whether App Check is enforced", async () => {
  const enabled = await handleRequest(request("/health"), enforcedEnv, depsFor(null));
  assert.deepEqual(await enabled.json(), {
    ok: true,
    service: "craftopia-api",
    appCheck: "enabled",
    shippingPaise: 12000,
    gstPercent: 0,
  });

  const disabled = await handleRequest(
    request("/health"),
    { FIREBASE_PROJECT_ID: PROJECT_ID },
    depsFor(null)
  );
  assert.equal((await disabled.json()).appCheck, "disabled");
});
