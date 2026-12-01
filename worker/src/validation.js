import { ApiError } from "./errors.js";

export const FLAT_SHIPPING_PAISE = 12000;
export const DEFAULT_GST_PERCENT = 0;
export const CURRENCY = "INR";
export const MAX_LINES = 25;
export const MAX_QUANTITY = 99;

export function normaliseGstPercent(value) {
  const percent = Number(value);
  if (!Number.isFinite(percent) || percent <= 0) return 0;
  return Math.min(100, percent);
}

function badRequest(message, code = "invalid_request") {
  throw new ApiError(400, code, message);
}

export function validateAddress(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    badRequest("A shipping address is required.", "invalid_address");
  }

  const address = {
    fullName: typeof raw.fullName === "string" ? raw.fullName.trim() : "",
    phone: typeof raw.phone === "string" ? raw.phone.trim() : "",
    address: typeof raw.address === "string" ? raw.address.trim() : "",
    city: typeof raw.city === "string" ? raw.city.trim() : "",
    pin: typeof raw.pin === "string" ? raw.pin.trim() : "",
  };

  if (address.fullName.length < 2 || address.fullName.length > 80) {
    badRequest("Please enter a valid full name.", "invalid_address");
  }
  if (!/^[+0-9()\-\s]{7,20}$/.test(address.phone)) {
    badRequest("Please enter a valid phone number.", "invalid_address");
  }
  if (address.address.length < 5 || address.address.length > 200) {
    badRequest("Please enter a valid address.", "invalid_address");
  }
  if (address.city.length < 2 || address.city.length > 80) {
    badRequest("Please enter a valid city.", "invalid_address");
  }
  if (!/^[0-9A-Za-z -]{4,10}$/.test(address.pin)) {
    badRequest("Please enter a valid PIN code.", "invalid_address");
  }

  return address;
}

export function validateCheckoutBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    badRequest("Invalid checkout request.");
  }

  if (!Array.isArray(body.items) || body.items.length === 0) {
    throw new ApiError(400, "empty_cart", "Your cart is empty.");
  }
  if (body.items.length > MAX_LINES) {
    badRequest("Your cart has too many different products.", "too_many_items");
  }

  const itemsById = new Map();
  for (const item of body.items) {
    if (!item || typeof item.id !== "string" || !item.id.trim()) {
      badRequest("Invalid cart item.", "invalid_item");
    }

    const id = item.id.trim();
    const quantity = Number(item.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
      badRequest("Invalid quantity.", "invalid_quantity");
    }

    itemsById.set(id, Math.min(MAX_QUANTITY, (itemsById.get(id) || 0) + quantity));
  }

  return {
    items: Array.from(itemsById, ([id, quantity]) => ({ id, quantity })),
    address: validateAddress(body.address),
    note: typeof body.note === "string" ? body.note.trim().slice(0, 500) : "",
  };
}

export function validatePaymentVerificationBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    badRequest("Invalid payment verification request.");
  }

  const fields = {
    orderId: typeof body.orderId === "string" ? body.orderId.trim() : "",
    razorpayOrderId: typeof body.razorpayOrderId === "string" ? body.razorpayOrderId.trim() : "",
    razorpayPaymentId:
      typeof body.razorpayPaymentId === "string" ? body.razorpayPaymentId.trim() : "",
    razorpaySignature:
      typeof body.razorpaySignature === "string" ? body.razorpaySignature.trim() : "",
  };

  if (!fields.orderId || !fields.razorpayOrderId || !fields.razorpayPaymentId || !fields.razorpaySignature) {
    badRequest("Incomplete payment details.", "invalid_payment");
  }

  return fields;
}

export function computeOrder(items, products, options = {}) {
  const shippingPaise = Number.isInteger(options.shippingPaise)
    ? options.shippingPaise
    : FLAT_SHIPPING_PAISE;
  const gstPercent = normaliseGstPercent(options.gstPercent ?? options.gst);
  const productMap = new Map(products.map((product) => [product.id, product]));
  const lines = [];
  let subtotalPaise = 0;

  for (const item of items) {
    const product = productMap.get(item.id);
    if (!product) {
      throw new ApiError(400, "product_unavailable", "One of the products is no longer available.");
    }

    const madeToOrder = product.madeToOrder === true;

    if (product.active === false || (!madeToOrder && product.soldOut === true)) {
      throw new ApiError(400, "product_unavailable", `"${product.name || "A product"}" is unavailable.`);
    }

    const unitPricePaise = Number(product.pricePaise);
    if (!Number.isInteger(unitPricePaise) || unitPricePaise <= 0) {
      throw new ApiError(500, "invalid_product", "A product has an invalid price.");
    }

    // Made-to-order products have no fixed stock: never sold out, never
    // decremented, never blocked by the 15-minute hold.
    if (!madeToOrder) {
      // Stock is the source of truth. A missing or malformed stock field fails
      // closed (0 available) instead of inventing inventory.
      const stock = product.stock === undefined ? 0 : product.stock;
      if (!Number.isInteger(stock) || stock < 0) {
        throw new ApiError(500, "invalid_product", "A product has an invalid stock count.");
      }
      if (stock === 0) {
        throw new ApiError(400, "out_of_stock", `"${product.name || "A product"}" is sold out.`);
      }
      if (item.quantity > stock) {
        throw new ApiError(
          400,
          "out_of_stock",
          `Only ${stock} of "${product.name || "this product"}" left in stock.`
        );
      }
    }

    const lineTotalPaise = unitPricePaise * item.quantity;
    if (!Number.isSafeInteger(lineTotalPaise) || lineTotalPaise <= 0) {
      throw new ApiError(400, "invalid_total", "The order amount is invalid.");
    }

    lines.push({
      productId: product.id,
      name: String(product.name || "Product").slice(0, 200),
      unitPricePaise,
      quantity: item.quantity,
      lineTotalPaise,
      madeToOrder,
    });
    subtotalPaise += lineTotalPaise;
  }

  const taxPaise = Math.round(subtotalPaise * (gstPercent / 100));
  const totalPaise = subtotalPaise + shippingPaise + taxPaise;

  if (!Number.isSafeInteger(totalPaise) || totalPaise <= 0) {
    throw new ApiError(400, "invalid_total", "The order amount is invalid.");
  }

  return {
    items: lines,
    subtotalPaise,
    shippingPaise,
    taxPaise,
    gstPercent,
    totalPaise,
    currency: CURRENCY,
  };
}
