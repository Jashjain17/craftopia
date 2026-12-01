import { ApiError } from "./errors.js";
import {
  validateCheckoutBody,
  validatePaymentVerificationBody,
} from "./validation.js";
import {
  createRazorpayOrder,
  fetchRazorpayPayment,
  verifyCheckoutSignature,
  verifyWebhookSignature,
} from "./razorpay.js";
import { isoNow } from "./util.js";

// How long a pending order holds stock before the scheduled sweep releases it.
export const STOCK_HOLD_MS = 15 * 60 * 1000;

function nowMs(deps) {
  return typeof deps.now === "function" ? deps.now() : Date.now();
}

function publicOrder(order) {
  return {
    id: order.id,
    status: order.status,
    items: order.items || [],
    subtotalPaise: order.subtotalPaise,
    shippingPaise: order.shippingPaise,
    taxPaise: order.taxPaise,
    gstPercent: Number(order.gstPercent) || 0,
    totalPaise: order.totalPaise,
    currency: order.currency,
    shippingAddress: order.shippingAddress,
    note: order.note || "",
    fulfillmentStatus: order.fulfillmentStatus || "processing",
    trackingNumber: order.trackingNumber || "",
    createdAt: order.createdAt,
    paidAt: order.paidAt || null,
    updatedAt: order.updatedAt || order.paidAt || order.createdAt,
  };
}

async function applyPaid({ store, order, payment, eventKey, deps }) {
  if (order.status === "paid") return;

  const timestamp = isoNow(nowMs(deps));
  await store.applyPaymentEvent({
    eventKey,
    orderId: order.id,
    userId: order.userId,
    status: "paid",
    paymentId: payment.id,
    fields: {
      status: "paid",
      razorpayPaymentId: payment.id,
      paidAt: timestamp,
      updatedAt: timestamp,
      // The stock is sold now, so the expiry sweep must not touch it.
      stockReleaseAt: null,
    },
    clearCart: true,
  });
}

async function applyFailed({ store, order, payment, eventKey, deps }) {
  if (order.status === "paid") return;

  const timestamp = isoNow(nowMs(deps));
  await store.applyPaymentEvent({
    eventKey,
    orderId: order.id,
    userId: order.userId,
    status: "failed",
    paymentId: payment.id,
    fields: {
      status: "failed",
      razorpayPaymentId: payment.id,
      failureCode: String(payment.error_code || ""),
      updatedAt: timestamp,
    },
    clearCart: false,
  });
}

export async function createCheckout({ user, body, env, store, deps = {} }) {
  const { items, address, note } = validateCheckoutBody(body);
  const now = nowMs(deps);
  const orderId = crypto.randomUUID();
  const createdAt = isoNow(now);

  // Stock is reserved and the order is created in one transaction, using
  // prices read from Firestore inside that transaction.
  const totals = await store.reserveOrder({
    orderId,
    userId: user.uid,
    email: user.email || "",
    items,
    note,
    shippingAddress: address,
    createdAt,
    stockReleaseAt: isoNow(now + STOCK_HOLD_MS),
  });

  let razorpayOrder;
  try {
    razorpayOrder = await createRazorpayOrder(
      env,
      {
        amountPaise: totals.totalPaise,
        receipt: orderId,
        notes: { orderId, uid: user.uid },
      },
      deps
    );
  } catch (error) {
    // The order never became payable, so return the hold immediately instead
    // of waiting for the expiry sweep.
    await store.releaseStock({ orderId, status: "payment_failed" }).catch(() => {});
    throw error;
  }

  try {
    await store.updateOrder(
      orderId,
      { razorpayOrderId: razorpayOrder.id, updatedAt: isoNow(nowMs(deps)) },
      ["razorpayOrderId", "updatedAt"]
    );
  } catch (error) {
    await store.releaseStock({ orderId, status: "payment_failed" }).catch(() => {});
    throw error;
  }

  return {
    orderId,
    razorpayOrderId: razorpayOrder.id,
    keyId: env.RAZORPAY_KEY_ID,
    amountPaise: totals.totalPaise,
    currency: totals.currency,
  };
}

export async function verifyCheckoutPayment({ user, body, env, store, deps = {} }) {
  const fields = validatePaymentVerificationBody(body);
  const order = await store.getOrder(fields.orderId);

  if (!order || order.userId !== user.uid) {
    throw new ApiError(404, "order_not_found", "Order not found.");
  }
  if (order.status === "paid") return { status: "paid", orderId: order.id };
  if (!order.razorpayOrderId || order.razorpayOrderId !== fields.razorpayOrderId) {
    throw new ApiError(400, "payment_mismatch", "Payment does not match this order.");
  }

  const valid = await verifyCheckoutSignature(
    fields.razorpayOrderId,
    fields.razorpayPaymentId,
    fields.razorpaySignature,
    env.RAZORPAY_KEY_SECRET
  );
  if (!valid) {
    throw new ApiError(401, "invalid_signature", "Payment signature is invalid.");
  }

  const payment = await fetchRazorpayPayment(env, fields.razorpayPaymentId, deps);

  if (
    payment.order_id !== order.razorpayOrderId ||
    Number(payment.amount) !== order.totalPaise ||
    payment.currency !== order.currency
  ) {
    throw new ApiError(400, "payment_mismatch", "Payment does not match this order.");
  }

  if (payment.status === "failed") {
    await applyFailed({
      store,
      order,
      payment,
      eventKey: `verify:${payment.id}`,
      deps,
    });
    return { status: "failed", orderId: order.id };
  }

  if (payment.status !== "captured") {
    return { status: "pending_payment", orderId: order.id };
  }

  await applyPaid({
    store,
    order,
    payment,
    eventKey: `verify:${payment.id}`,
    deps,
  });

  return { status: "paid", orderId: order.id };
}

export async function handleRazorpayWebhook({
  rawBody,
  signature,
  eventId,
  env,
  store,
  deps = {},
}) {
  const valid = await verifyWebhookSignature(
    rawBody,
    signature,
    env.RAZORPAY_WEBHOOK_SECRET
  );
  if (!valid) {
    throw new ApiError(401, "invalid_signature", "Invalid webhook signature.");
  }

  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    throw new ApiError(400, "invalid_payload", "Invalid webhook payload.");
  }

  const type = event?.event;
  const payment = event?.payload?.payment?.entity;

  if (!payment || (type !== "payment.captured" && type !== "payment.failed")) {
    return { status: "ignored" };
  }

  if (!payment.id || !payment.order_id) return { status: "ignored" };

  const order = await store.findOrderByRazorpayOrderId(payment.order_id);
  if (!order) return { status: "ignored" };

  if (Number(payment.amount) !== order.totalPaise || payment.currency !== order.currency) {
    console.error(
      JSON.stringify({
        level: "error",
        message: "Razorpay webhook amount/currency mismatch",
        orderId: order.id,
        eventType: type,
      })
    );
    return { status: "ignored" };
  }

  const eventKey = eventId || `${type}:${payment.id}`;

  if (type === "payment.captured") {
    await applyPaid({
      store,
      order,
      payment,
      eventKey: `webhook:${eventKey}`,
      deps,
    });
  } else {
    await applyFailed({
      store,
      order,
      payment,
      eventKey: `webhook:${eventKey}`,
      deps,
    });
  }

  return { status: "ok" };
}

export async function listOrders({ user, store }) {
  const orders = await store.listOrdersByUser(user.uid);
  return orders
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
    .map(publicOrder);
}

export async function getOrder({ user, orderId, store }) {
  const order = await store.getOrder(orderId);
  if (!order || order.userId !== user.uid) {
    throw new ApiError(404, "order_not_found", "Order not found.");
  }
  return publicOrder(order);
}

/**
 * Releases stock for pending orders whose 15-minute hold has lapsed. Called by
 * the Worker's cron trigger. Each release is its own transaction, so a failure
 * on one order does not block the rest.
 */
export async function releaseExpiredReservations({ store, deps = {}, limit = 5 }) {
  const expired = await store.listExpiringReservations(isoNow(nowMs(deps)), limit);
  const summary = { examined: expired.length, released: 0, failed: 0 };

  for (const order of expired) {
    try {
      const result = await store.releaseStock({ orderId: order.id, status: "expired" });
      if (result.released) summary.released += 1;
    } catch (error) {
      summary.failed += 1;
      console.error(
        JSON.stringify({
          level: "error",
          message: "Could not release expired stock",
          orderId: order.id,
          error: error?.message,
        })
      );
    }
  }

  return summary;
}
