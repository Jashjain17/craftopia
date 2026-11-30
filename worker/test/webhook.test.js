import test from "node:test";
import assert from "node:assert/strict";
import { handleRazorpayWebhook } from "../src/orders.js";
import {
  NOW_MS,
  createFakeStore,
  makeOrder,
  makeProduct,
  makeUser,
  makeWebhookSignature,
  razorpayFetch,
} from "./helpers.js";

const env = {
  RAZORPAY_KEY_ID: "rzp_test_key",
  RAZORPAY_KEY_SECRET: "rzp_test_secret",
  RAZORPAY_WEBHOOK_SECRET: "webhook_secret",
};

const deps = {
  now: () => NOW_MS,
  fetch: razorpayFetch({ amountPaise: 24900 }),
};

function capturedEvent(overrides = {}) {
  return {
    event: "payment.captured",
    payload: {
      payment: {
        entity: {
          id: "pay_1",
          order_id: "rzp_order_1",
          amount: 24900,
          currency: "INR",
          status: "captured",
          ...overrides,
        },
      },
    },
  };
}

test("marks a captured payment paid and clears the cart", async () => {
  const order = makeOrder();
  const store = createFakeStore({ products: [makeProduct()], orders: [order] });
  const rawBody = JSON.stringify(capturedEvent());

  const result = await handleRazorpayWebhook({
    rawBody,
    signature: makeWebhookSignature(rawBody, env.RAZORPAY_WEBHOOK_SECRET),
    eventId: "evt_1",
    env,
    store,
    deps,
  });

  assert.deepEqual(result, { status: "ok" });
  assert.equal(store.state.orders.get(order.id).status, "paid");
  assert.deepEqual(store.state.clearedCarts, [makeUser().uid]);
});

test("increments salesCount once when a payment is captured", async () => {
  const order = makeOrder();
  const store = createFakeStore({ products: [makeProduct()], orders: [order] });
  const rawBody = JSON.stringify(capturedEvent());
  const signature = makeWebhookSignature(rawBody, env.RAZORPAY_WEBHOOK_SECRET);

  await handleRazorpayWebhook({
    rawBody,
    signature,
    eventId: "evt_sales",
    env,
    store,
    deps,
  });
  assert.equal(store.state.products[0].salesCount, 1);

  await handleRazorpayWebhook({
    rawBody,
    signature,
    eventId: "evt_sales",
    env,
    store,
    deps,
  });
  assert.equal(store.state.products[0].salesCount, 1);
});

test("is idempotent for duplicate webhooks", async () => {
  const order = makeOrder();
  const store = createFakeStore({ products: [makeProduct()], orders: [order] });
  const rawBody = JSON.stringify(capturedEvent());
  const signature = makeWebhookSignature(rawBody, env.RAZORPAY_WEBHOOK_SECRET);

  await handleRazorpayWebhook({
    rawBody,
    signature,
    eventId: "evt_duplicate",
    env,
    store,
    deps,
  });
  await handleRazorpayWebhook({
    rawBody,
    signature,
    eventId: "evt_duplicate",
    env,
    store,
    deps,
  });

  assert.equal(store.state.orders.get(order.id).status, "paid");
  assert.equal(store.state.clearedCarts.length, 1);
});

test("rejects a webhook with an invalid signature", async () => {
  const order = makeOrder();
  const store = createFakeStore({ products: [makeProduct()], orders: [order] });
  const rawBody = JSON.stringify(capturedEvent());

  await assert.rejects(
    () =>
      handleRazorpayWebhook({
        rawBody,
        signature: "bad-signature",
        eventId: "evt_bad",
        env,
        store,
        deps,
      }),
    (error) => error.status === 401
  );

  assert.equal(store.state.orders.get(order.id).status, "pending_payment");
  assert.deepEqual(store.state.clearedCarts, []);
});

test("marks a failed payment failed without clearing the cart", async () => {
  const order = makeOrder();
  const store = createFakeStore({ products: [makeProduct()], orders: [order] });
  const rawBody = JSON.stringify({
    event: "payment.failed",
    payload: {
      payment: {
        entity: {
          id: "pay_failed",
          order_id: "rzp_order_1",
          amount: 24900,
          currency: "INR",
          status: "failed",
          error_code: "BAD_CARD",
        },
      },
    },
  });

  const result = await handleRazorpayWebhook({
    rawBody,
    signature: makeWebhookSignature(rawBody, env.RAZORPAY_WEBHOOK_SECRET),
    eventId: "evt_failed",
    env,
    store,
    deps,
  });

  assert.deepEqual(result, { status: "ok" });
  assert.equal(store.state.orders.get(order.id).status, "failed");
  assert.deepEqual(store.state.clearedCarts, []);
});

test("ignores a webhook whose amount does not match the order", async () => {
  const order = makeOrder();
  const store = createFakeStore({ products: [makeProduct()], orders: [order] });
  const rawBody = JSON.stringify(capturedEvent({ amount: 1 }));

  const result = await handleRazorpayWebhook({
    rawBody,
    signature: makeWebhookSignature(rawBody, env.RAZORPAY_WEBHOOK_SECRET),
    eventId: "evt_mismatch",
    env,
    store,
    deps,
  });

  assert.deepEqual(result, { status: "ignored" });
  assert.equal(store.state.orders.get(order.id).status, "pending_payment");
  assert.deepEqual(store.state.clearedCarts, []);
});

test("ignores events for unknown orders", async () => {
  const store = createFakeStore({ products: [makeProduct()], orders: [] });
  const rawBody = JSON.stringify(capturedEvent({ order_id: "rzp_unknown" }));

  const result = await handleRazorpayWebhook({
    rawBody,
    signature: makeWebhookSignature(rawBody, env.RAZORPAY_WEBHOOK_SECRET),
    eventId: "evt_unknown",
    env,
    store,
    deps,
  });

  assert.deepEqual(result, { status: "ignored" });
});
