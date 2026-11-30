import { ApiError } from "./errors.js";
import { hmacSha256Hex, timingSafeEqual } from "./util.js";

const RAZORPAY_API = "https://api.razorpay.com/v1";

function basicAuth(keyId, keySecret) {
  return `Basic ${btoa(`${keyId}:${keySecret}`)}`;
}

function requireConfig(env) {
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
    throw new ApiError(500, "server_not_configured", "Payments are not configured.");
  }
}

export async function createRazorpayOrder(env, { amountPaise, receipt, notes }, deps = {}) {
  requireConfig(env);
  const fetchFn = deps.fetch || fetch;

  let response;
  try {
    response = await fetchFn(`${RAZORPAY_API}/orders`, {
      method: "POST",
      headers: {
        Authorization: basicAuth(env.RAZORPAY_KEY_ID, env.RAZORPAY_KEY_SECRET),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        amount: amountPaise,
        currency: "INR",
        receipt,
        notes,
        payment_capture: 1,
      }),
    });
  } catch {
    throw new ApiError(502, "payment_provider_unavailable", "Could not reach Razorpay.");
  }

  let data;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok || !data?.id || Number(data.amount) !== amountPaise) {
    throw new ApiError(502, "payment_provider_error", "Could not create the payment order.");
  }

  return data;
}

export async function fetchRazorpayPayment(env, paymentId, deps = {}) {
  requireConfig(env);
  const fetchFn = deps.fetch || fetch;

  let response;
  try {
    response = await fetchFn(`${RAZORPAY_API}/payments/${encodeURIComponent(paymentId)}`, {
      headers: {
        Authorization: basicAuth(env.RAZORPAY_KEY_ID, env.RAZORPAY_KEY_SECRET),
      },
    });
  } catch {
    throw new ApiError(502, "payment_provider_unavailable", "Could not reach Razorpay.");
  }

  let data;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok || !data?.id) {
    throw new ApiError(502, "payment_provider_error", "Could not verify the payment.");
  }

  return data;
}

export async function verifyCheckoutSignature(orderId, paymentId, signature, keySecret) {
  if (!keySecret) return false;
  const expected = await hmacSha256Hex(keySecret, `${orderId}|${paymentId}`);
  return timingSafeEqual(expected, signature || "");
}

export async function verifyWebhookSignature(rawBody, signature, webhookSecret) {
  if (!webhookSecret) return false;
  const expected = await hmacSha256Hex(webhookSecret, rawBody);
  return timingSafeEqual(expected, signature || "");
}
