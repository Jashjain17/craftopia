import test from "node:test";
import assert from "node:assert/strict";
import { handleRequest, resetRateLimits } from "../src/index.js";
import { fromFirestoreFields } from "../src/firestore.js";
import { handleRazorpayWebhook, releaseExpiredReservations, STOCK_HOLD_MS } from "../src/orders.js";
import { Store } from "../src/store.js";
import { sha256Hex } from "../src/util.js";
import {
  PROJECT_ID,
  NOW_MS,
  createFakeStore,
  makeAddress,
  makeOrder,
  makeProduct,
  makeUser,
  makeWebhookSignature,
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
const item = { id: "ocean-keychain", quantity: 2 };

function request(path, { method = "POST", body } = {}) {
  const headers = { Authorization: "Bearer test-token" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  return new Request(`https://craftopia-api.test${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function depsFor({ store, fetchFn = razorpayFetch({ amountPaise: 61800 }) }) {
  return {
    store,
    fetch: fetchFn,
    now: () => NOW_MS,
    verifyToken: async () => user,
  };
}

test("reserves stock atomically and sets a 15-minute hold", async () => {
  resetRateLimits();
  const store = createFakeStore({ products: [makeProduct({ stock: 3 })] });
  const deps = depsFor({ store });

  const response = await handleRequest(
    request("/checkout/create", { body: { items: [item], address: makeAddress() } }),
    env,
    deps
  );

  assert.equal(response.status, 201);
  assert.equal(store.state.products[0].stock, 1);

  const order = store.state.createdOrders[0].data;
  assert.equal(order.stockReserved, true);
  assert.equal(order.stockReleased, false);
  assert.equal(order.stockReleaseAt, new Date(NOW_MS + STOCK_HOLD_MS).toISOString());
});

test("rejects checkout without touching stock when stock is insufficient", async () => {
  resetRateLimits();
  const store = createFakeStore({ products: [makeProduct({ stock: 1 })] });
  const deps = depsFor({ store });

  const response = await handleRequest(
    request("/checkout/create", { body: { items: [item], address: makeAddress() } }),
    env,
    deps
  );

  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.error.code, "out_of_stock");
  assert.equal(store.state.products[0].stock, 1);
  assert.equal(store.state.createdOrders.length, 0);
});

test("releases reserved stock when the payment provider fails", async () => {
  resetRateLimits();
  const store = createFakeStore({ products: [makeProduct({ stock: 10 })] });
  const deps = depsFor({
    store,
    fetchFn: async () => {
      throw new Error("provider down");
    },
  });

  const response = await handleRequest(
    request("/checkout/create", { body: { items: [item], address: makeAddress() } }),
    env,
    deps
  );

  assert.equal(response.status, 502);
  assert.equal(store.state.products[0].stock, 10);

  const order = store.state.createdOrders[0].data;
  const stored = store.state.orders.get(store.state.createdOrders[0].id);
  assert.equal(order.stockReserved, true);
  assert.equal(stored.status, "payment_failed");
  assert.equal(stored.stockReleased, true);
});

test("sweep releases only holds older than 15 minutes and skips paid orders", async () => {
  const store = createFakeStore({
    products: [makeProduct({ stock: 9 })],
    orders: [
      makeOrder({ id: "order-stale", stockReleaseAt: new Date(NOW_MS - 60_000).toISOString() }),
      makeOrder({ id: "order-fresh", stockReleaseAt: new Date(NOW_MS + 10 * 60_000).toISOString() }),
      makeOrder({
        id: "order-paid",
        status: "paid",
        stockReleaseAt: new Date(NOW_MS - 60_000).toISOString(),
      }),
    ],
  });

  const summary = await releaseExpiredReservations({ store, deps: { now: () => NOW_MS } });

  assert.deepEqual(summary, { examined: 1, released: 1, failed: 0 });
  assert.equal(store.state.products[0].stock, 10);
  assert.equal(store.state.orders.get("order-stale").status, "expired");
  assert.equal(store.state.orders.get("order-stale").stockReleased, true);
  assert.equal(store.state.orders.get("order-stale").stockReleaseAt, null);
  assert.equal(store.state.orders.get("order-fresh").stockReleased, false);
  assert.equal(store.state.orders.get("order-paid").stockReleased, false);
});

test("a capture that arrives after the hold expired is honoured and flagged", async () => {
  const order = makeOrder({
    id: "order-late",
    status: "expired",
    stockReleased: true,
    stockReleaseAt: null,
  });
  const store = createFakeStore({ products: [makeProduct()], orders: [order] });
  const rawBody = JSON.stringify({
    event: "payment.captured",
    payload: {
      payment: {
        entity: {
          id: "pay_late",
          order_id: order.razorpayOrderId,
          amount: order.totalPaise,
          currency: "INR",
          status: "captured",
        },
      },
    },
  });

  const result = await handleRazorpayWebhook({
    rawBody,
    signature: makeWebhookSignature(rawBody, env.RAZORPAY_WEBHOOK_SECRET),
    eventId: "evt_late",
    env,
    store,
    deps: { now: () => NOW_MS, fetch: razorpayFetch({ amountPaise: order.totalPaise }) },
  });

  assert.deepEqual(result, { status: "ok" });
  const stored = store.state.orders.get(order.id);
  assert.equal(stored.status, "paid");
  assert.equal(stored.stockConflict, true);
  assert.equal(stored.stockReleaseAt, null);
});

// ---------- Store.runTransaction against a fake Firestore REST client ----------

function fakeDb({ products = [], orders = {}, events = {}, commitHook } = {}) {
  const commits = [];
  const rollbacks = [];
  let transactionCount = 0;

  return {
    commits,
    rollbacks,
    documentName: (path) => path,
    async beginTransaction() {
      transactionCount += 1;
      return `tx-${transactionCount}`;
    },
    async getDocument(path) {
      return orders[path] ? { ...orders[path] } : null;
    },
    async batchGetDocuments(paths) {
      const found = [];
      for (const path of paths) {
        if (orders[path]) {
          found.push({ ...orders[path] });
          continue;
        }
        if (events[path]) {
          found.push({ ...events[path] });
          continue;
        }
        const product = products.find((entry) => path === `products/${entry.id}`);
        if (product) found.push({ ...product });
      }
      return found;
    },
    async commit(writes, { transaction } = {}) {
      if (commitHook) commitHook(writes, transaction);
      commits.push({ writes, transaction });
      return [];
    },
    async rollback(transaction) {
      rollbacks.push(transaction);
    },
  };
}

test("Store.reserveOrder writes the stock update and order create in one transaction", async () => {
  const db = fakeDb({ products: [makeProduct({ stock: 5 })] });
  const store = new Store(db, { now: () => new Date(NOW_MS).toISOString() });

  const totals = await store.reserveOrder({
    orderId: "order-tx",
    userId: user.uid,
    email: user.email,
    items: [{ id: "ocean-keychain", quantity: 2 }],
    note: "",
    shippingAddress: makeAddress(),
    createdAt: new Date(NOW_MS).toISOString(),
    stockReleaseAt: new Date(NOW_MS + STOCK_HOLD_MS).toISOString(),
  });

  assert.equal(totals.totalPaise, 61800);
  assert.equal(db.commits.length, 1);
  assert.equal(db.commits[0].transaction, "tx-1");
  assert.deepEqual(db.rollbacks, []);

  const writes = db.commits[0].writes;
  assert.equal(writes.length, 2);

  const stockWrite = writes.find((write) => write.update.name === "products/ocean-keychain");
  assert.deepEqual(stockWrite.update.fields.stock, { integerValue: "3" });
  assert.deepEqual(stockWrite.updateMask, { fieldPaths: ["stock"] });

  const orderWrite = writes.find((write) => write.update.name === "orders/order-tx");
  assert.deepEqual(orderWrite.currentDocument, { exists: false });
  const created = fromFirestoreFields(orderWrite.update.fields);
  assert.equal(created.totalPaise, 61800);
  assert.equal(created.stockReserved, true);
});

test("Store.runTransaction retries the whole transaction after an ABORTED commit", async () => {
  let attempt = 0;
  const db = fakeDb({
    products: [makeProduct({ stock: 5 })],
    commitHook: () => {
      attempt += 1;
      if (attempt === 1) {
        const error = new Error("ABORTED");
        error.isAborted = true;
        throw error;
      }
    },
  });
  const store = new Store(db, { now: () => new Date(NOW_MS).toISOString() });

  const totals = await store.reserveOrder({
    orderId: "order-retry",
    userId: user.uid,
    email: user.email,
    items: [{ id: "ocean-keychain", quantity: 1 }],
    note: "",
    shippingAddress: makeAddress(),
    createdAt: new Date(NOW_MS).toISOString(),
    stockReleaseAt: new Date(NOW_MS + STOCK_HOLD_MS).toISOString(),
  });

  assert.equal(totals.totalPaise, 36900);
  assert.equal(attempt, 2);
  assert.equal(db.commits.length, 1);
  assert.equal(db.rollbacks.length, 1);
});

test("Store.releaseStock restores stock and clears the hold", async () => {
  const order = makeOrder({ id: "order-1" });
  const db = fakeDb({
    products: [makeProduct({ stock: 9 })],
    orders: { "orders/order-1": order },
  });
  const store = new Store(db, { now: () => new Date(NOW_MS).toISOString() });

  const result = await store.releaseStock({ orderId: "order-1", status: "expired" });

  assert.equal(result.released, true);
  assert.equal(db.commits.length, 1);

  const writes = db.commits[0].writes;
  const stockWrite = writes.find((write) => write.update.name === "products/ocean-keychain");
  assert.deepEqual(stockWrite.update.fields.stock, { integerValue: "10" });

  const orderWrite = writes.find((write) => write.update.name === "orders/order-1");
  const fields = fromFirestoreFields(orderWrite.update.fields);
  assert.equal(fields.status, "expired");
  assert.equal(fields.stockReleased, true);
  assert.equal(fields.stockReleaseAt, null);
});

test("Store.applyPaymentEvent flags a capture that lands after the hold was released", async () => {
  const order = makeOrder({ id: "order-1", stockReleased: true, status: "expired" });
  const db = fakeDb({ orders: { "orders/order-1": order }, events: {} });
  const store = new Store(db, { now: () => new Date(NOW_MS).toISOString() });

  const result = await store.applyPaymentEvent({
    eventKey: "webhook:evt-late",
    orderId: "order-1",
    userId: "user-1",
    status: "paid",
    paymentId: "pay_1",
    fields: {
      status: "paid",
      razorpayPaymentId: "pay_1",
      paidAt: "2026-10-28T12:00:00.000Z",
      updatedAt: "2026-10-28T12:00:00.000Z",
      stockReleaseAt: null,
    },
    clearCart: true,
  });

  assert.equal(result.duplicate, false);
  const writes = db.commits[0].writes;

  const orderWrite = writes.find((write) => write.update.name === "orders/order-1");
  const fields = fromFirestoreFields(orderWrite.update.fields);
  assert.equal(fields.stockConflict, true);

  assert.ok(writes.some((write) => write.update.name.startsWith("orderEvents/")));
  assert.ok(writes.some((write) => write.delete === "users/user-1/cart/current"));
});

test("Store.applyPaymentEvent is idempotent for a duplicate event key", async () => {
  const eventKey = "webhook:evt-duplicate";
  const eventId = await sha256Hex(eventKey);
  const db = fakeDb({
    orders: { "orders/order-1": makeOrder() },
    events: { [`orderEvents/${eventId}`]: { orderId: "order-1", status: "paid" } },
  });
  const store = new Store(db, { now: () => new Date(NOW_MS).toISOString() });

  const result = await store.applyPaymentEvent({
    eventKey,
    orderId: "order-1",
    userId: "user-1",
    status: "paid",
    paymentId: "pay_1",
    fields: { status: "paid" },
    clearCart: true,
  });

  assert.equal(result.duplicate, true);
  assert.equal(db.commits.length, 0);
  assert.equal(db.rollbacks.length, 1);
});

test("Store.applyPaymentEvent increments salesCount for a paid order", async () => {
  const db = fakeDb({
    products: [makeProduct({ salesCount: 3 })],
    orders: { "orders/order-1": makeOrder() },
  });
  const store = new Store(db, { now: () => new Date(NOW_MS).toISOString() });

  const result = await store.applyPaymentEvent({
    eventKey: "webhook:sale",
    orderId: "order-1",
    userId: "user-1",
    status: "paid",
    paymentId: "pay_1",
    fields: {
      status: "paid",
      razorpayPaymentId: "pay_1",
      paidAt: "2026-10-28T12:00:00.000Z",
      updatedAt: "2026-10-28T12:00:00.000Z",
      stockReleaseAt: null,
    },
    clearCart: true,
  });

  assert.equal(result.duplicate, false);
  const writes = db.commits[0].writes;
  const salesWrite = writes.find((write) => write.update?.name === "products/ocean-keychain");
  assert.deepEqual(salesWrite.update.fields.salesCount, { integerValue: "4" });
});

test("Store.applyPaymentEvent does not recount an already paid order", async () => {
  const db = fakeDb({
    products: [makeProduct({ salesCount: 5 })],
    orders: { "orders/order-1": makeOrder({ status: "paid" }) },
  });
  const store = new Store(db, { now: () => new Date(NOW_MS).toISOString() });

  const result = await store.applyPaymentEvent({
    eventKey: "webhook:late-paid",
    orderId: "order-1",
    userId: "user-1",
    status: "paid",
    paymentId: "pay_2",
    fields: { status: "paid" },
    clearCart: true,
  });

  assert.equal(result.duplicate, true);
  assert.equal(db.commits.length, 0);
  assert.equal(db.rollbacks.length, 1);
});

test("Store.releaseStock is a no-op for an already released order", async () => {
  const order = makeOrder({ stockReleased: true, status: "expired" });
  const db = fakeDb({ products: [makeProduct({ stock: 9 })], orders: { "orders/order-1": order } });
  const store = new Store(db, { now: () => new Date(NOW_MS).toISOString() });

  const result = await store.releaseStock({ orderId: "order-1", status: "expired" });

  assert.equal(result.released, false);
  assert.equal(db.commits.length, 0);
  assert.equal(db.rollbacks.length, 1);
});

// ---------- made-to-order products ----------

function magazine() {
  return makeProduct({
    id: "mothers-day-magazine-edition-1",
    name: "Mother's Day Magazine – Edition 1",
    pricePaise: 44900,
    stock: 0,
    madeToOrder: true,
  });
}

const magazineId = "mothers-day-magazine-edition-1";

test("made-to-order checkout succeeds with zero stock and no expiry hold", async () => {
  resetRateLimits();
  const store = createFakeStore({ products: [magazine()] });
  const deps = depsFor({ store, fetchFn: razorpayFetch({ amountPaise: 101800 }) });

  const response = await handleRequest(
    request("/checkout/create", {
      body: {
        items: [{ id: magazineId, quantity: 2 }],
        address: makeAddress(),
      },
    }),
    env,
    deps
  );

  assert.equal(response.status, 201);
  assert.equal(store.state.products[0].stock, 0);

  const order = store.state.createdOrders[0].data;
  assert.equal(order.stockReserved, false);
  assert.equal(order.stockReleaseAt, undefined);
  assert.equal(order.items[0].madeToOrder, true);
  assert.equal(order.totalPaise, 101800);
});

test("Store.reserveOrder writes no stock for a made-to-order-only order", async () => {
  const db = fakeDb({ products: [magazine()] });
  const store = new Store(db, { now: () => new Date(NOW_MS).toISOString() });

  const totals = await store.reserveOrder({
    orderId: "order-mag",
    userId: user.uid,
    email: user.email,
    items: [{ id: magazineId, quantity: 2 }],
    note: "",
    shippingAddress: makeAddress(),
    createdAt: new Date(NOW_MS).toISOString(),
    stockReleaseAt: new Date(NOW_MS + STOCK_HOLD_MS).toISOString(),
  });

  assert.equal(totals.totalPaise, 101800);
  const writes = db.commits[0].writes;
  assert.equal(writes.length, 1);

  const created = fromFirestoreFields(writes[0].update.fields);
  assert.equal(created.stockReserved, false);
  assert.equal("stockReleaseAt" in created, false);
  assert.equal(created.items[0].madeToOrder, true);
});

test("mixed carts reserve stock only for stocked lines", async () => {
  const db = fakeDb({ products: [makeProduct({ stock: 3 }), magazine()] });
  const store = new Store(db, { now: () => new Date(NOW_MS).toISOString() });

  const totals = await store.reserveOrder({
    orderId: "order-mixed",
    userId: user.uid,
    email: user.email,
    items: [
      { id: "ocean-keychain", quantity: 2 },
      { id: magazineId, quantity: 1 },
    ],
    note: "",
    shippingAddress: makeAddress(),
    createdAt: new Date(NOW_MS).toISOString(),
    stockReleaseAt: new Date(NOW_MS + STOCK_HOLD_MS).toISOString(),
  });

  assert.equal(totals.totalPaise, 24900 * 2 + 44900 + 12000);

  const writes = db.commits[0].writes;
  const stockWrites = writes.filter((write) => write.update?.name.startsWith("products/"));
  assert.equal(stockWrites.length, 1);
  assert.equal(stockWrites[0].update.name, "products/ocean-keychain");
  assert.deepEqual(stockWrites[0].update.fields.stock, { integerValue: "1" });

  const orderWrite = writes.find((write) => write.update?.name.startsWith("orders/"));
  const created = fromFirestoreFields(orderWrite.update.fields);
  assert.equal(created.stockReserved, true);
  assert.equal(created.stockReleaseAt, new Date(NOW_MS + STOCK_HOLD_MS).toISOString());
});

test("Store.releaseStock never restocks made-to-order lines", async () => {
  const order = makeOrder({
    id: "order-mag",
    stockReleaseAt: null,
    stockReserved: false,
    items: [
      {
        productId: magazineId,
        name: "Mother's Day Magazine – Edition 1",
        unitPricePaise: 44900,
        quantity: 1,
        lineTotalPaise: 44900,
        madeToOrder: true,
      },
    ],
  });
  const db = fakeDb({ products: [magazine()], orders: { "orders/order-mag": order } });
  const store = new Store(db, { now: () => new Date(NOW_MS).toISOString() });

  const result = await store.releaseStock({ orderId: "order-mag", status: "payment_failed" });

  assert.equal(result.released, true);
  const writes = db.commits[0].writes;
  assert.equal(writes.filter((write) => write.update?.name.startsWith("products/")).length, 0);

  const orderWrite = writes.find((write) => write.update?.name === "orders/order-mag");
  assert.equal(fromFirestoreFields(orderWrite.update.fields).status, "payment_failed");
});
