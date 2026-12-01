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

  if (!response.ok) {
    const providerError = data?.error || {};
    const detail = [providerError.description, providerError.reason, providerError.code]
      .filter((value) => typeof value === "string" && value.length > 0)
      .join(" — ");
    console.error(
      JSON.stringify({
        level: "error",
        message: "Razorpay order creation failed",
        status: response.status,
        code: providerError.code || "",
        description: providerError.description || "",
      })
    );
    throw new ApiError(
      502,
      "payment_provider_error",
      detail
        ? `Razorpay: ${detail}`
        : `Razorpay order creation failed (HTTP ${response.status}).`
    );
  }

  if (!data?.id) {
    throw new ApiError(502, "payment_provider_error", "Razorpay did not return an order id.");
  }

  if (Number(data.amount) !== amountPaise) {
    throw new ApiError(
      502,
      "payment_amount_mismatch",
      `Razorpay returned amount ${data.amount} but expected ${amountPaise}.`
    );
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
