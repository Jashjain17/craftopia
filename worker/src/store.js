import { FirestoreRest, toFirestoreFields } from "./firestore.js";
import { ApiError } from "./errors.js";
import { getGoogleAccessToken } from "./google-auth.js";
import { sha256Hex } from "./util.js";
import { computeOrder, FLAT_SHIPPING_PAISE, normaliseGstPercent } from "./validation.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class Store {
  constructor(db, {
    now = () => new Date().toISOString(),
    maxTransactionAttempts = 5,
    shippingPaise = FLAT_SHIPPING_PAISE,
    gstPercent = 0,
  } = {}) {
    this.db = db;
    this.now = now;
    this.maxTransactionAttempts = maxTransactionAttempts;
    this.shippingPaise = Number.isInteger(shippingPaise) ? shippingPaise : FLAT_SHIPPING_PAISE;
    this.gstPercent = normaliseGstPercent(gstPercent);
  }

  /**
   * Runs `work` inside a Firestore read-write transaction. Reads are joined to
   * the transaction so Firestore rejects the commit if any read document
   * changed. On ABORTED the whole transaction is retried from the start.
   */
  async runTransaction(work) {
    let lastError;

    for (let attempt = 1; attempt <= this.maxTransactionAttempts; attempt += 1) {
      const transaction = await this.db.beginTransaction();
      const writes = [];
      const tx = {
        // batchGet instead of GET: the same transactional read semantics, and
        // it behaves consistently on the emulator and in production.
        get: async (path) => {
          const documents = await this.db.batchGetDocuments([path], { transaction });
          return documents[0] || null;
        },
        batchGet: (paths) => this.db.batchGetDocuments(paths, { transaction }),
        create: (path, data) => {
          writes.push({
            update: {
              name: this.db.documentName(path),
              fields: toFirestoreFields(data),
            },
            currentDocument: { exists: false },
          });
        },
        update: (path, data, mask = Object.keys(data)) => {
          writes.push({
            update: {
              name: this.db.documentName(path),
              fields: toFirestoreFields(data),
            },
            updateMask: { fieldPaths: mask },
            currentDocument: { exists: true },
          });
        },
        delete: (path) => {
          writes.push({ delete: this.db.documentName(path) });
        },
      };

      try {
        const result = await work(tx);

        if (writes.length === 0) {
          await this.db.rollback(transaction).catch(() => {});
          return result;
        }

        await this.db.commit(writes, { transaction });
        return result;
      } catch (error) {
        lastError = error;
        await this.db.rollback(transaction).catch(() => {});

        const retryable = error?.isRetryable || error?.isAborted;
        if (!retryable || attempt === this.maxTransactionAttempts) throw error;
        await sleep(20 * 2 ** (attempt - 1) + Math.floor(Math.random() * 20));
      }
    }

    throw lastError;
  }

  async getProducts(ids) {
    if (!Array.isArray(ids) || ids.length === 0) return [];
    return this.db.batchGetDocuments(ids.map((id) => `products/${id}`));
  }

  getOrder(orderId) {
    return this.db.getDocument(`orders/${orderId}`);
  }

  async findOrderByRazorpayOrderId(razorpayOrderId) {
    const orders = await this.db.queryCollection("orders", "razorpayOrderId", razorpayOrderId, 1);
    return orders[0] || null;
  }

  listOrdersByUser(uid) {
    return this.db.queryCollection("orders", "userId", uid, 50);
  }

  listAllOrders() {
    return this.db.listCollection("orders");
  }

  listProducts() {
    return this.db.listCollection("products");
  }

  getProduct(productId) {
    return this.db.getDocument(`products/${productId}`);
  }

  saveProduct(productId, data) {
    return this.db.setDocument(`products/${productId}`, data);
  }

  updateProduct(productId, data, mask = Object.keys(data)) {
    return this.db.updateDocument(`products/${productId}`, data, mask);
  }

  deleteProduct(productId) {
    return this.db.deleteDocument(`products/${productId}`);
  }

  async deleteAccountData(userId, addressIds = []) {
    const safeIds = Array.isArray(addressIds)
      ? addressIds.filter((id) => typeof id === "string" && /^[A-Za-z0-9_-]+$/.test(id))
      : [];

    for (const addressId of safeIds) {
      await this.db.deleteDocument(`users/${userId}/addresses/${addressId}`).catch(() => {});
    }
    await this.db.deleteDocument(`users/${userId}/cart/current`).catch(() => {});
    await this.db.deleteDocument(`users/${userId}`).catch(() => {});

    return { deleted: true };
  }

  /**
   * Atomically: re-reads products, recalculates the order from server prices,
   * decrements each stocked product, and creates the pending order document.
   * Made-to-order lines are never stock-checked or decremented, and an order
   * made up only of made-to-order lines gets no expiry hold at all.
   * If any product cannot cover the quantity, nothing is written.
   */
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
    return this.runTransaction(async (tx) => {
      const products = await tx.batchGet(items.map((item) => `products/${item.id}`));
      const totals = computeOrder(items, products, {
        shippingPaise: this.shippingPaise,
        gstPercent: this.gstPercent,
      });
      const byId = new Map(products.map((product) => [product.id, product]));
      const reservedLines = totals.items.filter((line) => !line.madeToOrder);

      for (const line of reservedLines) {
        const product = byId.get(line.productId);
        tx.update(`products/${product.id}`, { stock: product.stock - line.quantity }, ["stock"]);
      }

      const hasStockHold = reservedLines.length > 0;

      tx.create(`orders/${orderId}`, {
        userId,
        email,
        items: totals.items,
        subtotalPaise: totals.subtotalPaise,
        shippingPaise: totals.shippingPaise,
        taxPaise: totals.taxPaise,
        gstPercent: this.gstPercent,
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
        // No hold for a made-to-order-only order: leave the field out entirely
        // so the expiry query never sees it.
        stockReleaseAt: hasStockHold ? stockReleaseAt : undefined,
        createdAt,
        updatedAt: createdAt,
      });

      return totals;
    });
  }

  /**
   * Atomically returns every reserved unit to its product and marks the order
   * as released. Safe to call repeatedly: the transaction is a no-op when the
   * order is already released or paid.
   */
  async releaseStock({ orderId, status }) {
    const releasedAt = this.now();

    return this.runTransaction(async (tx) => {
      const order = await tx.get(`orders/${orderId}`);
      if (!order) return { released: false, reason: "missing" };
      if (order.stockReleased) return { released: false, reason: "already_released" };
      if (order.status === "paid") return { released: false, reason: "paid" };

      const items = Array.isArray(order.items) ? order.items : [];
      const productIds = Array.from(
        new Set(items.map((item) => item.productId).filter((id) => typeof id === "string"))
      );
      const products = productIds.length ? await tx.batchGet(productIds.map((id) => `products/${id}`)) : [];
      const byId = new Map(products.map((product) => [product.id, product]));

      for (const line of items) {
        // Made-to-order lines never held stock, so there is nothing to return.
        if (line.madeToOrder) continue;
        const product = byId.get(line.productId);
        if (!product) continue;
        const current = Number.isInteger(product.stock) ? product.stock : 0;
        const quantity = Number.isInteger(line.quantity) ? line.quantity : 0;
        tx.update(`products/${product.id}`, { stock: current + quantity }, ["stock"]);
      }

      tx.update(
        `orders/${orderId}`,
        {
          status,
          stockReleased: true,
          stockReleasedAt: releasedAt,
          stockReleaseAt: null,
          updatedAt: releasedAt,
        },
        ["status", "stockReleased", "stockReleasedAt", "stockReleaseAt", "updatedAt"]
      );

      return { released: true, orderId };
    });
  }

  /**
   * Orders whose 15-minute stock hold has lapsed. `stockReleaseAt` is cleared
   * when an order is released or paid, so a range query on it stays cheap and
   * needs no composite index.
   */
  async listExpiringReservations(nowIso, limit = 10) {
    const orders = await this.db.queryCollection("orders", "stockReleaseAt", nowIso, limit, {
      op: "LESS_THAN_OR_EQUAL",
    });
    return orders.filter((order) => !order.stockReleased && order.status !== "paid");
  }

  updateOrder(orderId, data, mask = Object.keys(data)) {
    return this.db.updateDocument(`orders/${orderId}`, data, mask);
  }

  async applyPaymentEvent({
    eventKey,
    orderId,
    userId,
    status,
    paymentId,
    fields,
    clearCart,
  }) {
    const eventId = await sha256Hex(eventKey);

    return this.runTransaction(async (tx) => {
      // The event document is the idempotency key: if it already exists this
      // payment has been processed, so there is nothing to write.
      const existing = await tx.get(`orderEvents/${eventId}`);
      if (existing) return { duplicate: true };

      const order = await tx.get(`orders/${orderId}`);
      if (!order) throw new ApiError(404, "order_not_found", "Order not found.");

      // A paid order can never be downgraded by a late failure, and a second
      // capture event (verify + webhook) must not count the same sale twice.
      if (order.status === "paid") return { duplicate: true };

      const writeFields = { ...fields };
      // The caller's order snapshot may predate a sweep that returned the
      // stock, so decide the conflict flag from the transaction's fresh read.
      if (status === "paid" && order.stockReleased) writeFields.stockConflict = true;

      tx.create(`orderEvents/${eventId}`, {
        orderId,
        status,
        paymentId,
        createdAt: this.now(),
      });
      tx.update(`orders/${orderId}`, writeFields, Object.keys(writeFields));

      // Paid orders are the only thing that moves the Featured / Best Selling
      // ranking. Aggregate per product so a duplicate line cannot double-write.
      if (status === "paid") {
        const quantities = new Map();
        for (const line of Array.isArray(order.items) ? order.items : []) {
          const productId = line.productId;
          const quantity = Number.isInteger(line.quantity) ? line.quantity : 0;
          if (typeof productId !== "string" || quantity <= 0) continue;
          quantities.set(productId, (quantities.get(productId) || 0) + quantity);
        }

        const productIds = [...quantities.keys()];
        const products = productIds.length
          ? await tx.batchGet(productIds.map((id) => `products/${id}`))
          : [];
        const byId = new Map(products.map((product) => [product.id, product]));

        for (const [productId, quantity] of quantities) {
          const product = byId.get(productId);
          if (!product) continue;
          const current = Number.isInteger(product.salesCount) ? product.salesCount : 0;
          tx.update(`products/${productId}`, { salesCount: current + quantity }, ["salesCount"]);
        }
      }

      if (clearCart) tx.delete(`users/${userId}/cart/current`);

      return { duplicate: false };
    });
  }
}

export async function createStore(env, deps = {}) {
  const accessToken = await getGoogleAccessToken(env, deps);
  const db = new FirestoreRest({
    projectId: env.FIREBASE_PROJECT_ID,
    accessToken,
    fetchFn: deps.fetch || fetch,
    host: deps.firestoreHost,
  });

  return new Store(db, {
    now: () => {
      const nowMs = typeof deps.now === "function" ? deps.now() : Date.now();
      return new Date(nowMs).toISOString();
    },
    shippingPaise: FLAT_SHIPPING_PAISE,
    gstPercent: normaliseGstPercent(env.GST_PERCENT),
  });
}
