import { ApiError, FirestoreCommitError } from "./errors.js";
import { verifyAppCheckToken } from "./app-check.js";
import { verifyFirebaseIdToken } from "./firebase-token.js";
import { verifyWebhookSignature } from "./razorpay.js";
import { createStore } from "./store.js";
import { FLAT_SHIPPING_PAISE, normaliseGstPercent } from "./validation.js";
import {
  createCheckout,
  getOrder,
  handleRazorpayWebhook,
  listOrders,
  releaseExpiredReservations,
  verifyCheckoutPayment,
} from "./orders.js";
import {
  adminMe,
  createAdminProduct,
  deleteAdminProduct,
  listAdminOrders,
  listAdminProducts,
  requireAdmin,
  updateAdminOrder,
  updateAdminProduct,
} from "./admin.js";

const rateBuckets = new Map();
const RATE_WINDOW_MS = 60_000;
const USER_LIMIT = 5;
const IP_LIMIT = 20;
const MAX_JSON_BYTES = 32 * 1024;
const MAX_WEBHOOK_BYTES = 128 * 1024;

export function resetRateLimits() {
  rateBuckets.clear();
}

function checkBucket(key, limit) {
  const now = Date.now();
  let bucket = rateBuckets.get(key);

  if (!bucket || now - bucket.start >= RATE_WINDOW_MS) {
    bucket = { start: now, count: 1 };
    rateBuckets.set(key, bucket);
    return;
  }

  bucket.count += 1;
  if (bucket.count > limit) {
    throw new ApiError(429, "rate_limited", "Too many attempts. Please wait a minute and try again.");
  }

  if (rateBuckets.size > 2000) {
    for (const [bucketKey, value] of rateBuckets) {
      if (now - value.start >= RATE_WINDOW_MS) rateBuckets.delete(bucketKey);
    }
  }
}

function enforceCheckoutRateLimit(request, user, deps = {}) {
  if (typeof deps.rateLimiter === "function") {
    deps.rateLimiter(user.uid);
    return;
  }

  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  checkBucket(`user:${user.uid}`, USER_LIMIT);
  checkBucket(`ip:${ip}`, IP_LIMIT);
}

function parseAllowedOrigins(env) {
  return String(env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function appCheckEnabled(env) {
  return String(env.APP_CHECK_ENABLED || "").toLowerCase() === "true";
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = parseAllowedOrigins(env);
  const headers = {
    Vary: "Origin",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Firebase-AppCheck",
    "Access-Control-Max-Age": "600",
  };

  if (origin && allowed.includes(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }

  return headers;
}

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

async function readJson(request, maxBytes = MAX_JSON_BYTES) {
  const contentLength = Number(request.headers.get("content-length") || 0);
  if (contentLength > maxBytes) {
    throw new ApiError(413, "payload_too_large", "Request is too large.");
  }

  const text = await request.text();
  if (text.length > maxBytes) {
    throw new ApiError(413, "payload_too_large", "Request is too large.");
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, "invalid_json", "Invalid JSON request.");
  }
}

async function requireUser(request, env, deps) {
  const header = request.headers.get("Authorization") || "";
  if (!header.startsWith("Bearer ")) {
    throw new ApiError(401, "unauthenticated", "Sign in to continue.");
  }

  const token = header.slice("Bearer ".length).trim();
  if (!token) throw new ApiError(401, "unauthenticated", "Sign in to continue.");

  const verify = deps.verifyToken || verifyFirebaseIdToken;
  return verify(token, env.FIREBASE_PROJECT_ID, deps);
}

async function requireAppCheck(request, env, deps) {
  if (!appCheckEnabled(env)) return;

  const token = (request.headers.get("X-Firebase-AppCheck") || "").trim();
  if (!token) {
    throw new ApiError(
      401,
      "app_check_required",
      "App verification failed. Reload the page and try again."
    );
  }

  const verify = deps.verifyAppCheck || verifyAppCheckToken;
  await verify(token, env, deps);
}

async function getStore(env, deps) {
  if (deps.store) return deps.store;
  return createStore(env, deps);
}

function errorResponse(error, requestId, path, cors) {
  const status = error instanceof ApiError || error instanceof FirestoreCommitError
    ? error.status
    : 500;
  const code = error instanceof ApiError ? error.code : "internal_error";
  const message =
    error instanceof ApiError
      ? error.message
      : error instanceof FirestoreCommitError
        ? "Firestore request failed."
        : "Something went wrong.";

  console.error(
    JSON.stringify({
      level: "error",
      requestId,
      path,
      status,
      code,
      error: error?.message,
    })
  );

  return json({ error: { code, message, requestId } }, status, cors);
}

export async function handleRequest(request, env, deps = {}) {
  const started = Date.now();
  const requestId = crypto.randomUUID();
  const url = new URL(request.url);
  const cors = corsHeaders(request, env);

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors });
  }

  try {
    if (request.method === "GET" && url.pathname === "/health") {
      return json(
        {
          ok: true,
          service: "craftopia-api",
          appCheck: appCheckEnabled(env) ? "enabled" : "disabled",
          shippingPaise: FLAT_SHIPPING_PAISE,
          gstPercent: normaliseGstPercent(env.GST_PERCENT),
        },
        200,
        cors
      );
    }

    if (request.method === "POST" && url.pathname === "/webhooks/razorpay") {
      const contentLength = Number(request.headers.get("content-length") || 0);
      if (contentLength > MAX_WEBHOOK_BYTES) {
        throw new ApiError(413, "payload_too_large", "Webhook payload is too large.");
      }

      const rawBody = await request.text();
      if (rawBody.length > MAX_WEBHOOK_BYTES) {
        throw new ApiError(413, "payload_too_large", "Webhook payload is too large.");
      }

      const signature = request.headers.get("x-razorpay-signature") || "";
      if (
        !(await verifyWebhookSignature(rawBody, signature, env.RAZORPAY_WEBHOOK_SECRET))
      ) {
        throw new ApiError(401, "invalid_signature", "Invalid webhook signature.");
      }

      const store = await getStore(env, deps);
      const result = await handleRazorpayWebhook({
        rawBody,
        signature,
        eventId: request.headers.get("x-razorpay-event-id") || "",
        env,
        store,
        deps,
      });

      return json(result, 200, cors);
    }

    if (
      request.method === "POST" &&
      (url.pathname === "/checkout/create" || url.pathname === "/checkout/verify")
    ) {
      await requireAppCheck(request, env, deps);
      const user = await requireUser(request, env, deps);
      const store = await getStore(env, deps);
      const body = await readJson(request);

      if (url.pathname === "/checkout/create") {
        enforceCheckoutRateLimit(request, user, deps);
        const result = await createCheckout({ user, body, env, store, deps });
        return json(result, 201, cors);
      }

      const result = await verifyCheckoutPayment({ user, body, env, store, deps });
      return json(result, 200, cors);
    }

    if (request.method === "GET" && url.pathname === "/orders") {
      await requireAppCheck(request, env, deps);
      const user = await requireUser(request, env, deps);
      const store = await getStore(env, deps);
      const orders = await listOrders({ user, store });
      return json({ orders }, 200, cors);
    }

    if (request.method === "GET" && url.pathname.startsWith("/orders/")) {
      await requireAppCheck(request, env, deps);
      const user = await requireUser(request, env, deps);
      const store = await getStore(env, deps);
      const orderId = decodeURIComponent(url.pathname.slice("/orders/".length));
      if (!orderId || orderId.includes("/")) {
        throw new ApiError(404, "not_found", "Not found.");
      }
      const order = await getOrder({ user, orderId, store });
      return json({ order }, 200, cors);
    }

    if (request.method === "GET" && url.pathname === "/admin/me") {
      await requireAppCheck(request, env, deps);
      const user = await requireUser(request, env, deps);
      return json(adminMe(user, env), 200, cors);
    }

    if (url.pathname.startsWith("/admin/")) {
      await requireAppCheck(request, env, deps);
      const user = await requireUser(request, env, deps);
      requireAdmin(user, env);
      const store = await getStore(env, deps);

      if (request.method === "GET" && url.pathname === "/admin/products") {
        return json({ products: await listAdminProducts({ store }) }, 200, cors);
      }

      if (request.method === "POST" && url.pathname === "/admin/products") {
        const body = await readJson(request);
        return json(await createAdminProduct({ body, store }), 201, cors);
      }

      const productMatch = url.pathname.match(/^\/admin\/products\/([^/]+)$/);
      if (productMatch) {
        const productId = decodeURIComponent(productMatch[1]);
        if (request.method === "PATCH") {
          const body = await readJson(request);
          return json(await updateAdminProduct({ productId, body, store }), 200, cors);
        }
        if (request.method === "DELETE") {
          return json(await deleteAdminProduct({ productId, store }), 200, cors);
        }
      }

      if (request.method === "GET" && url.pathname === "/admin/orders") {
        return json({ orders: await listAdminOrders({ store }) }, 200, cors);
      }

      const fulfillmentMatch = url.pathname.match(/^\/admin\/orders\/([^/]+)\/fulfillment$/);
      if (request.method === "PATCH" && fulfillmentMatch) {
        const body = await readJson(request);
        return json(
          await updateAdminOrder({
            orderId: decodeURIComponent(fulfillmentMatch[1]),
            body,
            store,
          }),
          200,
          cors
        );
      }

      throw new ApiError(404, "not_found", "Not found.");
    }

    if (request.method === "DELETE" && url.pathname === "/account") {
      await requireAppCheck(request, env, deps);
      const user = await requireUser(request, env, deps);
      const store = await getStore(env, deps);
      let body = {};
      try {
        body = await readJson(request);
      } catch {
        body = {};
      }
      const result = await store.deleteAccountData(user.uid, body?.addressIds || []);
      return json(result, 200, cors);
    }

    throw new ApiError(404, "not_found", "Not found.");
  } catch (error) {
    return errorResponse(error, requestId, url.pathname, cors);
  } finally {
    const durationMs = Date.now() - started;
    if (url.pathname !== "/health") {
      console.log(
        JSON.stringify({
          level: "info",
          requestId,
          method: request.method,
          path: url.pathname,
          durationMs,
        })
      );
    }
  }
}

export async function handleScheduled(env, deps = {}) {
  const store = await getStore(env, deps);
  return releaseExpiredReservations({ store, deps });
}

export default {
  async fetch(request, env) {
    return handleRequest(request, env);
  },

  // Cron trigger: release stock held by checkout attempts that never paid.
  async scheduled(controller, env, ctx) {
    try {
      const summary = await handleScheduled(env);
      console.log(JSON.stringify({ level: "info", event: "stock_sweep", ...summary }));
    } catch (error) {
      console.error(
        JSON.stringify({
          level: "error",
          event: "stock_sweep_failed",
          error: error?.message,
        })
      );
      throw error;
    }
  },
};
