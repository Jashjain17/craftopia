import { createHmac, generateKeyPairSync, sign } from "node:crypto";
import { computeOrder } from "../src/validation.js";

export const PROJECT_ID = "carftopia";
export const NOW_MS = Date.UTC(2026, 9, 28, 12, 0, 0);
export const APP_ID = "1:275727944452:web:e6945d8daf3bfa703f9e51";

export function makeUser({ uid = "user-1", email = "user@example.com" } = {}) {
  return { uid, email, name: "Test User" };
}

export function makeProduct(overrides = {}) {
  return {
    id: "ocean-keychain",
    name: "Resin keychain — ocean",
    pricePaise: 24900,
    active: true,
    soldOut: false,
    stock: 10,
    madeToOrder: false,
    salesCount: 0,
    ...overrides,
  };
}

export function makeAddress(overrides = {}) {
  return {
    fullName: "Test User",
    phone: "+91 98765 43210",
    address: "12 Resin Lane",
    city: "Bengaluru",
    pin: "560038",
    ...overrides,
  };
}

export function makeOrder(overrides = {}) {
  return {
    id: "order-1",
    userId: "user-1",
    email: "user@example.com",
    items: [
      {
        productId: "ocean-keychain",
        name: "Resin keychain — ocean",
        unitPricePaise: 24900,
        quantity: 1,
        lineTotalPaise: 24900,
      },
    ],
    subtotalPaise: 24900,
    shippingPaise: 0,
    taxPaise: 0,
    totalPaise: 24900,
    currency: "INR",
    shippingAddress: makeAddress(),
    note: "",
    status: "pending_payment",
    paymentProvider: "razorpay",
    razorpayOrderId: "rzp_order_1",
    razorpayPaymentId: "",
    stockReserved: true,
    stockReleased: false,
    stockReleaseAt: "2026-10-28T12:15:00.000Z",
    createdAt: "2026-10-28T12:00:00.000Z",
    updatedAt: "2026-10-28T12:00:00.000Z",
    ...overrides,
  };
}

export function createFakeStore({ products = [], orders = [] } = {}) {
  const state = {
    products: products.map((product) => ({ ...product })),
    orders: new Map(orders.map((order) => [order.id, { ...order }])),
    events: new Set(),
    clearedCarts: [],
    createdOrders: [],
    released: [],
    updates: [],
  };

  return {
    state,

    async getProducts(ids) {
      return state.products.filter((product) => ids.includes(product.id));
    },

    // Mirrors Store.reserveOrder: compute prices/stock from the "database",
    // decrement stock, then create the pending order.
    async reserveOrder({
      orderId,
      userId,
      email,
      items,
      note,
      shippingAddress,
      createdAt,
      stockReleaseAt,
    }) {
      const products = state.products.filter((product) => items.some((item) => item.id === product.id));
      const totals = computeOrder(items, products);
      const byId = new Map(products.map((product) => [product.id, product]));
      const reservedLines = totals.items.filter((line) => !line.madeToOrder);

      for (const line of reservedLines) {
        byId.get(line.productId).stock -= line.quantity;
      }

      const hasStockHold = reservedLines.length > 0;

      const data = {
        userId,
        email,
        items: totals.items,
        subtotalPaise: totals.subtotalPaise,
        shippingPaise: totals.shippingPaise,
        taxPaise: totals.taxPaise,
        totalPaise: totals.totalPaise,
        currency: totals.currency,
        shippingAddress,
        note,
        status: "pending_payment",
        paymentProvider: "razorpay",
        razorpayOrderId: "",
        razorpayPaymentId: "",
        stockReserved: hasStockHold,
        stockReleased: false,
        stockReleaseAt: hasStockHold ? stockReleaseAt : undefined,
        createdAt,
        updatedAt: createdAt,
      };

      state.createdOrders.push({ id: orderId, data });
      state.orders.set(orderId, { id: orderId, ...data });
      return totals;
    },

    async releaseStock({ orderId, status }) {
      const order = state.orders.get(orderId);
      if (!order) return { released: false, reason: "missing" };
      if (order.stockReleased) return { released: false, reason: "already_released" };
      if (order.status === "paid") return { released: false, reason: "paid" };

      for (const line of order.items || []) {
        if (line.madeToOrder) continue;
        const product = state.products.find((entry) => entry.id === line.productId);
        if (!product) continue;
        const current = Number.isInteger(product.stock) ? product.stock : 0;
        product.stock = current + (Number.isInteger(line.quantity) ? line.quantity : 0);
      }

      order.status = status;
      order.stockReleased = true;
      order.stockReleasedAt = new Date(NOW_MS).toISOString();
      order.stockReleaseAt = null;
      state.released.push(orderId);
      return { released: true, orderId };
    },

    async listExpiringReservations(nowIso, limit = 10) {
      return [...state.orders.values()]
        .filter(
          (order) =>
            order.stockReleaseAt &&
            order.stockReleaseAt <= nowIso &&
            !order.stockReleased &&
            order.status !== "paid"
        )
        .slice(0, limit);
    },

    async createOrder(id, data) {
      state.createdOrders.push({ id, data });
      state.orders.set(id, { id, ...data });
    },

    async updateOrder(id, data) {
      const order = state.orders.get(id);
      if (!order) throw new Error("Order not found");
      Object.assign(order, data);
      state.updates.push({ id, data });
    },

    async getOrder(id) {
      return state.orders.get(id) || null;
    },

    async findOrderByRazorpayOrderId(razorpayOrderId) {
      return (
        [...state.orders.values()].find((order) => order.razorpayOrderId === razorpayOrderId) ||
        null
      );
    },

    async listOrdersByUser(uid) {
      return [...state.orders.values()].filter((order) => order.userId === uid);
    },

    async applyPaymentEvent({
      eventKey,
      orderId,
      userId,
      status,
      paymentId,
      fields,
      clearCart,
    }) {
      if (state.events.has(eventKey)) return { duplicate: true };
      const order = state.orders.get(orderId);
      if (!order) throw new Error("Order not found");
      if (order.status === "paid") return { duplicate: true };

      state.events.add(eventKey);
      const writeFields = { ...fields };
      // Mirrors Store.applyPaymentEvent: a capture after the hold expired is
      // flagged on the order.
      if (status === "paid" && order.stockReleased) writeFields.stockConflict = true;
      Object.assign(order, writeFields);
      order.lastEvent = { status, paymentId };

      if (status === "paid") {
        for (const line of order.items || []) {
          const product = state.products.find((entry) => entry.id === line.productId);
          if (!product) continue;
          const quantity = Number.isInteger(line.quantity) ? line.quantity : 0;
          product.salesCount = (Number.isInteger(product.salesCount) ? product.salesCount : 0) + quantity;
        }
      }

      if (clearCart) state.clearedCarts.push(userId);
      return { duplicate: false };
    },
  };
}

export function base64url(value) {
  return Buffer.from(value).toString("base64url");
}

export function createFirebaseTestKeys() {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });

  const jwk = publicKey.export({ format: "jwk" });
  jwk.kid = "test-key";
  jwk.alg = "RS256";
  jwk.use = "sig";

  return { publicKey, privateKey, jwk };
}

export function createFirebaseToken({
  privateKey,
  kid = "test-key",
  projectId = PROJECT_ID,
  overrides = {},
}) {
  const nowSeconds = Math.floor(NOW_MS / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", kid, typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({
      sub: "user-1",
      aud: projectId,
      iss: `https://securetoken.google.com/${projectId}`,
      iat: nowSeconds,
      exp: nowSeconds + 3600,
      email: "user@example.com",
      ...overrides,
    })
  );
  const unsigned = `${header}.${payload}`;
  const signature = sign("sha256", Buffer.from(unsigned), privateKey).toString("base64url");
  return `${unsigned}.${signature}`;
}

export function fetchJwks(jwk) {
  return async (url) => {
    if (String(url).includes("securetoken@system.gserviceaccount.com")) {
      return new Response(JSON.stringify({ keys: [jwk] }), {
        status: 200,
        headers: { "cache-control": "public, max-age=3600" },
      });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
}

export function createAppCheckTestKeys() {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });

  const jwk = publicKey.export({ format: "jwk" });
  jwk.kid = "app-check-key";
  jwk.alg = "RS256";
  jwk.use = "sig";

  return { publicKey, privateKey, jwk };
}

export function createAppCheckToken({
  privateKey,
  kid = "app-check-key",
  overrides = {},
}) {
  const nowSeconds = Math.floor(NOW_MS / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", kid, typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({
      sub: APP_ID,
      aud: [`projects/${PROJECT_ID}`],
      iss: "https://firebaseappcheck.googleapis.com/275727944452",
      iat: nowSeconds,
      exp: nowSeconds + 3600,
      ...overrides,
    })
  );
  const unsigned = `${header}.${payload}`;
  const signature = sign("sha256", Buffer.from(unsigned), privateKey).toString("base64url");
  return `${unsigned}.${signature}`;
}

export function fetchAppCheckJwks(jwk) {
  return async (url) => {
    if (String(url).includes("firebaseappcheck.googleapis.com/v1/jwks")) {
      return new Response(JSON.stringify({ keys: [jwk] }), {
        status: 200,
        headers: { "cache-control": "public, max-age=3600" },
      });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
}

export function razorpayFetch({ amountPaise, paymentStatus = "captured", paymentId = "pay_1" }) {
  return async (url, options = {}) => {
    const text = String(url);

    if (text.endsWith("/v1/orders")) {
      const body = JSON.parse(options.body || "{}");
      return new Response(
        JSON.stringify({
          id: `rzp_order_${body.receipt}`,
          amount: body.amount,
          currency: "INR",
          status: "created",
          receipt: body.receipt,
        }),
        { status: 200 }
      );
    }

    if (text.includes("/v1/payments/")) {
      return new Response(
        JSON.stringify({
          id: paymentId,
          order_id: "rzp_order_1",
          amount: amountPaise,
          currency: "INR",
          status: paymentStatus,
        }),
        { status: 200 }
      );
    }

    throw new Error(`Unexpected Razorpay fetch: ${url}`);
  };
}

export function makeWebhookSignature(body, secret) {
  return createHmac("sha256", secret).update(body).digest("hex");
}
