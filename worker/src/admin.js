import { ApiError } from "./errors.js";

const FULFILLMENT_STATUSES = new Set(["processing", "shipped", "delivered"]);
const DEFAULT_PALETTE = ["#efe7db", "#dccbb2", "#b89a75", "#faf6f0"];

export function adminEmails(env) {
  return String(env.ADMIN_EMAILS || "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
}

export function isAdmin(user, env) {
  const email = String(user?.email || "").trim().toLowerCase();
  return Boolean(email) && adminEmails(env).includes(email);
}

export function adminMe(user, env) {
  return { admin: isAdmin(user, env), email: String(user?.email || "") };
}

export function requireAdmin(user, env) {
  if (!isAdmin(user, env)) {
    throw new ApiError(403, "admin_required", "Admin access is required.");
  }
}

function text(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function slugify(value) {
  return text(value, 120)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function normaliseImages(raw) {
  const values = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(/[\n,]+/)
      : [];
  return [...new Set(
    values
      .map((value) => String(value || "").trim())
      .filter((value) => /^(https?:\/\/|assets\/)/i.test(value))
  )].slice(0, 20);
}

function pricePaiseFrom(value) {
  const price = Number(value);
  if (!Number.isFinite(price) || price <= 0) {
    throw new ApiError(400, "invalid_price", "Price must be greater than 0.");
  }
  const paise = Math.round(price * 100);
  if (!Number.isSafeInteger(paise) || paise > 100_000_000) {
    throw new ApiError(400, "invalid_price", "Price is too large.");
  }
  return paise;
}

function stockFrom(value, { optional = false } = {}) {
  if ((value === undefined || value === null || value === "") && optional) return null;
  const stock = Number(value);
  if (!Number.isInteger(stock) || stock < 0 || stock > 100_000) {
    throw new ApiError(400, "invalid_stock", "Stock must be a whole number between 0 and 100000.");
  }
  return stock;
}

function productIdFor(name, existingIds) {
  const base = slugify(name) || "product";
  let id = base;
  let suffix = 2;
  while (existingIds.has(id)) {
    id = `${base}-${suffix}`;
    suffix += 1;
  }
  return id;
}

export async function listAdminProducts({ store }) {
  const products = await store.listProducts();
  return products.sort((a, b) => {
    const added = String(b.addedAt || "").localeCompare(String(a.addedAt || ""));
    return added !== 0 ? added : String(a.name || "").localeCompare(String(b.name || ""));
  });
}

export async function createAdminProduct({ body, store }) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError(400, "invalid_product", "Product details are required.");
  }

  const name = text(body.name ?? body.title, 200);
  if (name.length < 2) throw new ApiError(400, "invalid_name", "Enter a product title.");

  const pricePaise = pricePaiseFrom(body.price);
  const madeToOrder = body.madeToOrder === true || body.mode === "made-to-order";
  const stock = madeToOrder ? null : stockFrom(body.stock ?? 0);
  const category = text(body.category, 80) || "Magazines";
  const subCategory = text(body.subCategory, 80);
  const description = text(body.description, 4000);
  const images = normaliseImages(body.images ?? body.imageUrls ?? body.image);
  const existing = await store.listProducts();
  const id = productIdFor(name, new Set(existing.map((product) => product.id)));
  const now = new Date().toISOString();
  const data = {
    name,
    pricePaise,
    category,
    subCategory,
    subSlug: slugify(subCategory) || slugify(category),
    addedAt: now.slice(0, 10),
    soldOut: false,
    madeToOrder,
    salesCount: 0,
    description,
    image: images[0] || "",
    images,
    active: true,
    art: "art",
    palette: DEFAULT_PALETTE,
    source: "admin",
    createdAt: now,
    updatedAt: now,
  };
  if (!madeToOrder) data.stock = stock;

  await store.saveProduct(id, data);
  return { product: { ...data, id, price: pricePaise / 100 } };
}

export async function updateAdminProduct({ productId, body, store }) {
  if (!productId) throw new ApiError(400, "invalid_product", "Product id is required.");
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError(400, "invalid_product", "Product changes are required.");
  }

  const existing = await store.getProduct(productId);
  if (!existing) throw new ApiError(404, "product_not_found", "Product not found.");

  const patch = {};
  if (body.name !== undefined || body.title !== undefined) {
    const name = text(body.name ?? body.title, 200);
    if (name.length < 2) throw new ApiError(400, "invalid_name", "Enter a product title.");
    patch.name = name;
  }
  if (body.category !== undefined) patch.category = text(body.category, 80);
  if (body.subCategory !== undefined) {
    patch.subCategory = text(body.subCategory, 80);
    patch.subSlug = slugify(patch.subCategory) || slugify(patch.category || existing.category);
  }
  if (body.price !== undefined) patch.pricePaise = pricePaiseFrom(body.price);
  if (body.description !== undefined) patch.description = text(body.description, 4000);
  if (body.images !== undefined || body.imageUrls !== undefined) {
    const images = normaliseImages(body.images ?? body.imageUrls);
    patch.images = images;
    patch.image = images[0] || "";
  }

  const modeChanged = body.madeToOrder !== undefined || body.mode !== undefined;
  if (modeChanged) {
    const madeToOrder = body.madeToOrder === true || body.mode === "made-to-order";
    patch.madeToOrder = madeToOrder;
    patch.soldOut = false;
    if (!madeToOrder) patch.stock = stockFrom(body.stock ?? existing.stock ?? 0);
  } else if (body.stock !== undefined) {
    if (existing.madeToOrder === true) {
      throw new ApiError(400, "invalid_stock", "Switch the product to fixed stock before setting stock.");
    }
    patch.stock = stockFrom(body.stock);
  }

  if (!Object.keys(patch).length) {
    throw new ApiError(400, "invalid_product", "No product changes were provided.");
  }
  patch.updatedAt = new Date().toISOString();
  await store.updateProduct(productId, patch, Object.keys(patch));
  return { product: { ...existing, ...patch, id: productId } };
}

export async function deleteAdminProduct({ productId, store }) {
  const existing = await store.getProduct(productId);
  if (!existing) throw new ApiError(404, "product_not_found", "Product not found.");
  await store.deleteProduct(productId);
  return { deleted: true, id: productId };
}

function adminOrder(order) {
  return {
    id: order.id,
    userId: order.userId,
    email: order.email || "",
    status: order.status,
    items: order.items || [],
    subtotalPaise: order.subtotalPaise,
    shippingPaise: order.shippingPaise,
    taxPaise: order.taxPaise,
    gstPercent: Number(order.gstPercent) || 0,
    totalPaise: order.totalPaise,
    currency: order.currency,
    shippingAddress: order.shippingAddress || {},
    note: order.note || "",
    fulfillmentStatus: order.fulfillmentStatus || "processing",
    trackingNumber: order.trackingNumber || "",
    createdAt: order.createdAt,
    paidAt: order.paidAt || null,
    updatedAt: order.updatedAt || order.createdAt,
  };
}

export async function listAdminOrders({ store }) {
  const orders = await store.listAllOrders();
  return orders
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
    .map(adminOrder);
}

export async function updateAdminOrder({ orderId, body, store }) {
  if (!orderId) throw new ApiError(400, "invalid_order", "Order id is required.");
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError(400, "invalid_order", "Fulfillment details are required.");
  }

  const order = await store.getOrder(orderId);
  if (!order) throw new ApiError(404, "order_not_found", "Order not found.");

  const status = body.fulfillmentStatus ?? body.status;
  if (status !== undefined && !FULFILLMENT_STATUSES.has(status)) {
    throw new ApiError(400, "invalid_fulfillment", "Invalid fulfillment status.");
  }
  const trackingNumber =
    body.trackingNumber === undefined ? undefined : text(body.trackingNumber, 80);

  const patch = {};
  if (status !== undefined) patch.fulfillmentStatus = status;
  if (trackingNumber !== undefined) patch.trackingNumber = trackingNumber;
  if (!Object.keys(patch).length) {
    throw new ApiError(400, "invalid_fulfillment", "No fulfillment changes were provided.");
  }
  patch.updatedAt = new Date().toISOString();
  if (status === "delivered") patch.deliveredAt = patch.updatedAt;

  await store.updateOrder(orderId, patch, Object.keys(patch));
  return { order: adminOrder({ ...order, ...patch, id: orderId }) };
}
