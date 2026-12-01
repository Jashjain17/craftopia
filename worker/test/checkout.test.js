import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { handleRequest, resetRateLimits } from "../src/index.js";
import {
  PROJECT_ID,
  NOW_MS,
  createFakeStore,
  makeAddress,
  makeOrder,
  makeProduct,
  makeUser,
  razorpayFetch,
} from "./helpers.js";

const env = {
  FIREBASE_PROJECT_ID: PROJECT_ID,
  ALLOWED_ORIGINS: "http://localhost:8123",
  RAZORPAY_KEY_ID: "rzp_test_key",
  RAZORPAY_KEY_SECRET: "rzp_test_secret",
  RAZORPAY_WEBHOOK_SECRET: "webhook_secret",
};

const user = makeUser();
const otherUser = makeUser({ uid: "user-2", email: "other@example.com" });

function depsFor({ store, fetchFn = razorpayFetch({ amountPaise: 24900 }), currentUser = user }) {
  return {
    store,
    fetch: fetchFn,
    now: () => NOW_MS,
    verifyToken: async () => currentUser,
  };
}

function request(path, { method = "POST", token = "test-token", body, origin } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (origin) headers.Origin = origin;

  return new Request(`https://craftopia-api.test${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const validBody = {
  items: [{ id: "ocean-keychain", quantity: 2 }],
  address: makeAddress(),
  note: "Gift wrap",
};

test("rejects unauthenticated checkout before touching the store", async () => {
  resetRateLimits();
  const store = createFakeStore({ products: [makeProduct()] });
  const deps = depsFor({ store });

  const response = await handleRequest(
    request("/checkout/create", { token: "", body: validBody }),
    env,
    deps
  );

  assert.equal(response.status, 401);
  assert.equal(store.state.createdOrders.length, 0);
});

test("creates an order from server prices and ignores tampered client prices", async () => {
  resetRateLimits();
  const store = createFakeStore({ products: [makeProduct()] });
  const deps = depsFor({ store });

  const response = await handleRequest(
    request("/checkout/create", {
      body: {
        ...validBody,
        items: [
          {
            id: "ocean-keychain",
            quantity: 2,
            price: 1,
            unitPricePaise: 1,
            lineTotalPaise: 1,
          },
        ],
        subtotalPaise: 1,
        totalPaise: 1,
      },
    }),
    env,
    deps
  );

  assert.equal(response.status, 201);
  const data = await response.json();
  assert.equal(data.amountPaise, 61800);
  assert.equal(store.state.createdOrders[0].data.totalPaise, 61800);
  assert.equal(store.state.createdOrders[0].data.items[0].unitPricePaise, 24900);
});

test("rejects an unavailable product", async () => {
  resetRateLimits();
  const store = createFakeStore({ products: [makeProduct({ soldOut: true })] });
  const deps = depsFor({ store });

  const response = await handleRequest(
    request("/checkout/create", { body: validBody }),
    env,
    deps
  );

  assert.equal(response.status, 400);
  assert.equal(store.state.createdOrders.length, 0);
});

test("returns 429 after too many checkout attempts", async () => {
  resetRateLimits();
  const store = createFakeStore({ products: [makeProduct()] });
  const deps = depsFor({ store });
  const statuses = [];

  for (let i = 0; i < 6; i += 1) {
    const response = await handleRequest(
      request("/checkout/create", { body: validBody }),
      env,
      deps
    );
    statuses.push(response.status);
  }

  assert.deepEqual(statuses, [201, 201, 201, 201, 201, 429]);
});

test("authenticates payment with the Razorpay signature and clears the cart", async () => {
  resetRateLimits();
  const order = makeOrder();
  const store = createFakeStore({ products: [makeProduct()], orders: [order] });
  const paymentId = "pay_1";
  const signature = createHmac("sha256", env.RAZORPAY_KEY_SECRET)
    .update(`${order.razorpayOrderId}|${paymentId}`)
    .digest("hex");

  const deps = depsFor({
    store,
    fetchFn: razorpayFetch({
      amountPaise: order.totalPaise,
      paymentId,
      paymentStatus: "captured",
    }),
  });

  const response = await handleRequest(
    request("/checkout/verify", {
      body: {
        orderId: order.id,
        razorpayOrderId: order.razorpayOrderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: signature,
      },
    }),
    env,
    deps
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "paid", orderId: order.id });
  assert.equal(store.state.orders.get(order.id).status, "paid");
  assert.deepEqual(store.state.clearedCarts, [user.uid]);
});

test("rejects a forged checkout payment callback", async () => {
  resetRateLimits();
  const order = makeOrder();
  const store = createFakeStore({ products: [makeProduct()], orders: [order] });
  const deps = depsFor({
    store,
    fetchFn: razorpayFetch({ amountPaise: order.totalPaise }),
  });

  const response = await handleRequest(
    request("/checkout/verify", {
      body: {
        orderId: order.id,
        razorpayOrderId: order.razorpayOrderId,
        razorpayPaymentId: "pay_forged",
        razorpaySignature: "not-a-valid-signature",
      },
    }),
    env,
    deps
  );

  assert.equal(response.status, 401);
  assert.equal(store.state.orders.get(order.id).status, "pending_payment");
  assert.deepEqual(store.state.clearedCarts, []);
});

test("lists only the authenticated user's orders and blocks others", async () => {
  resetRateLimits();
  const ownOrder = makeOrder({ id: "order-own", userId: user.uid });
  const otherOrder = makeOrder({ id: "order-other", userId: otherUser.uid });
  const store = createFakeStore({ orders: [ownOrder, otherOrder] });
  const deps = depsFor({ store });

  const listResponse = await handleRequest(
    request("/orders", { method: "GET" }),
    env,
    deps
  );
  assert.equal(listResponse.status, 200);
  const list = await listResponse.json();
  assert.deepEqual(
    list.orders.map((entry) => entry.id),
    ["order-own"]
  );

  const forbiddenResponse = await handleRequest(
    request("/orders/order-other", { method: "GET" }),
    env,
    deps
  );
  assert.equal(forbiddenResponse.status, 404);
});

test("sets CORS only for an allowed origin", async () => {
  resetRateLimits();
  const store = createFakeStore({ products: [makeProduct()] });
  const deps = depsFor({ store });

  const allowed = await handleRequest(
    request("/health", { method: "GET", token: "", origin: "http://localhost:8123" }),
    env,
    deps
  );
  assert.equal(allowed.headers.get("access-control-allow-origin"), "http://localhost:8123");

  const blocked = await handleRequest(
    request("/health", { method: "GET", token: "", origin: "https://evil.example" }),
    env,
    deps
  );
  assert.equal(blocked.headers.get("access-control-allow-origin"), null);
});
