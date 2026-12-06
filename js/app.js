import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  onAuthStateChanged,
  signOut,
} from "https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js";
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  doc,
  getDoc,
  setDoc,
  addDoc,
  deleteDoc,
  collection,
  getDocs,
  query,
  where,
  onSnapshot,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js";
import {
  initializeAppCheck,
  ReCaptchaV3Provider,
  getToken as getAppCheckToken,
} from "https://www.gstatic.com/firebasejs/11.6.0/firebase-app-check.js";
import { firebaseConfig } from "./firebase-config.js";
import { APP_CHECK_SITE_KEY, APP_CHECK_DEBUG_TOKEN } from "./app-check-config.js";
import { API_BASE_URL, IS_LOCAL_PREVIEW } from "./api-config.js?v=20261202";
import { PRODUCTS as STATIC_PRODUCTS } from "./products.js";

const firebaseApp = initializeApp(firebaseConfig);
const auth = getAuth(firebaseApp);
const db = initializeFirestore(firebaseApp, {
  localCache: persistentLocalCache({
    tabManager: persistentMultipleTabManager(),
  }),
});
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: "select_account" });

// App Check is optional: without a configured reCAPTCHA v3 site key the app
// still works, and the Worker decides whether to enforce the header.
const APP_CHECK_CONFIGURED =
  typeof APP_CHECK_SITE_KEY === "string" &&
  APP_CHECK_SITE_KEY.length > 0 &&
  !APP_CHECK_SITE_KEY.includes("REPLACE");

let appCheck = null;

if (APP_CHECK_CONFIGURED) {
  try {
    if (APP_CHECK_DEBUG_TOKEN) {
      self.FIREBASE_APPCHECK_DEBUG_TOKEN = APP_CHECK_DEBUG_TOKEN;
    }
    appCheck = initializeAppCheck(firebaseApp, {
      provider: new ReCaptchaV3Provider(APP_CHECK_SITE_KEY),
      isTokenAutoRefreshEnabled: true,
    });
  } catch (error) {
    console.warn("Could not initialize Firebase App Check.", error);
  }
}

(() => {
  // The storefront only shows products loaded from Firestore. js/products.js
  // is kept for the separate seed tooling and is never a display fallback.
  let PRODUCTS = [];
  let catalogState = "loading"; // loading | ready | empty | error
  let cartSyncPending = false;

  // ---------- product artwork (line icons, drawn locally — no image files) ----------

  const svgIcon = (body) =>
    `<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

  const ICONS = {
    wick: svgIcon(`
      <path d="M23 12c2.5 6 2.5 11 0 17s-2.5 11 0 17"/>
      <path d="M32 10c2.5 6 2.5 12 0 18s-2.5 12 0 18"/>
      <path d="M41 12c2.5 6 2.5 11 0 17s-2.5 11 0 17"/>
      <rect x="20" y="47" width="6" height="8" rx="1.5"/>
      <rect x="29" y="47" width="6" height="8" rx="1.5"/>
      <rect x="38" y="47" width="6" height="8" rx="1.5"/>
    `),
    jar: svgIcon(`
      <rect x="17" y="21" width="30" height="33" rx="4"/>
      <path d="M17 30h30"/><path d="M22 21v-7h20v7"/><path d="M27 38h10"/>
    `),
    box: svgIcon(`
      <path d="M32 10 54 20v24L32 54 10 44V20L32 10Z"/>
      <path d="M10 20l22 10 22-10"/><path d="M32 30v24"/>
    `),
    mold: svgIcon(`
      <path d="M10 28c0-6 4-10 10-10h24c6 0 10 4 10 10v9c0 7-5 12-12 12H22c-7 0-12-5-12-12v-9Z"/>
      <circle cx="23" cy="33" r="4.5"/>
      <rect x="32" y="28.5" width="9" height="9" rx="2"/>
      <ellipse cx="47" cy="34" rx="4" ry="5"/>
    `),
    pigment: svgIcon(`
      <rect x="23" y="27" width="18" height="24" rx="3"/>
      <path d="M28 27v-8h8v8"/><path d="M32 19v-6"/><path d="M29 13h6"/>
      <path d="M27 36h10"/>
    `),
    flakes: svgIcon(`
      <path d="M32 10l3.2 10.8L46 24l-10.8 3.2L32 38l-3.2-10.8L18 24l10.8-3.2L32 10Z"/>
      <path d="M47 38l1.6 5.4L54 45l-5.4 1.6L47 52l-1.6-5.4L40 45l5.4-1.6L47 38Z"/>
      <path d="M17 38l1 3.4 3.4 1-3.4 1L17 47l-1-3.6-3.4-1 3.4-1 1-3.4Z"/>
    `),
    cups: svgIcon(`
      <path d="M17 16h28l-3.5 36h-21L17 16Z"/><path d="M17 24h28"/>
      <path d="M24 32h9"/><path d="M24 39h9"/><path d="M24 46h9"/>
    `),
    art: svgIcon(`
      <circle cx="32" cy="32" r="21"/>
      <path d="M17 38c5-11 15-15 24-9 6 4 6 12 0 15-5 3-11 1-13-4-2-4 1-8 5-8 3 0 5 2 5 5"/>
    `),
    thali: svgIcon(`
      <ellipse cx="32" cy="35" rx="22" ry="13"/>
      <ellipse cx="32" cy="35" rx="17.5" ry="9"/>
      <circle cx="23.5" cy="34" r="3.2"/>
      <circle cx="32.5" cy="31.5" r="2.8"/>
      <circle cx="41" cy="34.5" r="3.2"/>
    `),
    hanging: svgIcon(`
      <path d="M32 8v10"/>
      <path d="M32 18l10 9-10 9-10-9 10-9Z"/>
      <path d="M32 36v7"/><path d="M25 43h14"/>
      <path d="M27 47v7"/><path d="M37 47v7"/>
    `),
    card: svgIcon(`
      <rect x="14" y="20" width="36" height="24" rx="3"/>
      <path d="M14 27h36"/><path d="M22 35h9"/>
      <circle cx="41" cy="35" r="4"/>
    `),
    magazine: svgIcon(`
      <path d="M13 18h16c2.8 0 5 2.2 5 5v24c0-2.8-2.2-5-5-5H13V18Z"/>
      <path d="M51 18H35c-2.8 0-5 2.2-5 5v24c0-2.8 2.2-5 5-5h16V18Z"/>
      <path d="M18 25h10"/><path d="M18 31h8"/>
      <path d="M36 25h10"/><path d="M38 31h8"/>
    `),
    nameplate: svgIcon(`
      <rect x="10" y="24" width="44" height="20" rx="3"/>
      <path d="M17 31h30"/><path d="M23 38h18"/>
      <path d="M18 24v-6"/><path d="M46 24v-6"/>
    `),
    frame: svgIcon(`
      <rect x="13" y="12" width="38" height="40" rx="2"/>
      <path d="M20 46V29c0-6.6 5.4-12 12-12s12 5.4 12 12v17"/>
      <path d="M27 46V32c0-2.8 2.2-5 5-5s5 2.2 5 5v14"/>
    `),
    keychain: svgIcon(`
      <circle cx="23" cy="20" r="6"/>
      <path d="M27 24l6 6"/>
      <rect x="32" y="30" width="19" height="16" rx="4"/>
      <circle cx="41.5" cy="38" r="2"/>
    `),
    sipper: svgIcon(`
      <path d="M21 19h22l-3 33H24L21 19Z"/>
      <path d="M18.5 19h27"/>
      <path d="M36 7l-4 12"/>
      <path d="M27 28h11"/>
    `),
  };

  // ---------- state ----------

  const VIEWS = {
    browse: { defaultSort: "featured" },
    "all-products": { defaultSort: "alpha-asc" },
  };

  const MAGAZINE_CATEGORY = "Magazines";
  const MAGAZINE_SLUG = "magazines";
  const MAGAZINE_SUB_ORDER = ["mothers-day", "anniversary", "birthday", "valentines-love"];

  const CART_KEY = "craftopia-cart-v1";
  const CART_NOTE_KEY = "craftopia-cart-note";
  const NEWSLETTER_KEY = "craftopia-newsletter";
  const API_ROOT = API_BASE_URL.replace(/\/+$/, "");
  const API_CONFIGURED = Boolean(API_ROOT) && !API_ROOT.includes("REPLACE");
  const DELIVERY_NOTICE = "Ships & delivers within 15 days";
  const SITE_URL = "https://www.thecraftopia.in";
  const DEFAULT_META_DESCRIPTION = "Craftopia is a small-batch shop for resin art, handmade pieces, and the supplies to make your own.";
  const DEFAULT_OG_IMAGE = `${SITE_URL}/assets/magazines/birthday/edition-1.jpg`;
  const storeSettings = { shippingPaise: 12000 };

  const state = {
    view: "browse",
    sort: "featured",
    availability: "all",
    price: "all",
    category: null,
    subCategory: null,
    quantity: 1,
  };

  const grid = document.getElementById("productGrid");
  const count = document.getElementById("productCount");
  const collectionTitle = document.getElementById("collectionTitle");
  const collectionSection = document.getElementById("collectionSection");
  const productPage = document.getElementById("productPage");
  const productDetail = document.getElementById("productDetail");
  const relatedProducts = document.getElementById("relatedProducts");
  const cartPage = document.getElementById("cartPage");
  const cartContent = document.getElementById("cartContent");
  const cartTitle = document.getElementById("cartTitle");
  const checkoutPage = document.getElementById("checkoutPage");
  const checkoutContent = document.getElementById("checkoutContent");
  const checkoutTitle = document.getElementById("checkoutTitle");
  const bagLink = document.getElementById("bagLink");
  const cartCountEl = document.getElementById("cartCount");
  const authPage = document.getElementById("authPage");
  const authPanel = document.getElementById("authPanel");
  const accountPage = document.getElementById("accountPage");
  const accountContent = document.getElementById("accountContent");
  const accountTabs = Array.from(document.querySelectorAll("[data-account-tab]"));
  const adminPage = document.getElementById("adminPage");
  const adminContent = document.getElementById("adminContent");
  const adminTabs = Array.from(document.querySelectorAll("[data-admin-tab]"));
  const adminNoticeEl = document.getElementById("adminNotice");
  const adminEmailEl = document.getElementById("adminEmail");
  const adminLink = document.getElementById("adminLink");
  const invoiceModal = document.getElementById("invoiceModal");
  const invoiceBody = document.getElementById("invoiceBody");
  const invoiceClose = document.getElementById("invoiceClose");
  const invoicePrint = document.getElementById("invoicePrint");
  const adminProductEditModal = document.getElementById("adminProductEditModal");
  const adminProductEditForm = document.getElementById("adminProductEditForm");
  const adminEditImagePreview = document.getElementById("adminEditImagePreview");
  const adminEditError = document.getElementById("adminEditError");
  const adminEditClose = document.getElementById("adminEditClose");
  const profileLink = document.getElementById("profileLink");
  const backLink = document.querySelector(".back-link");
  const navLinks = Array.from(document.querySelectorAll("[data-view]"));
  const subcategoryBar = document.getElementById("subcategoryBar");
  const searchToggle = document.getElementById("searchToggle");
  const searchOverlay = document.getElementById("searchOverlay");
  const searchInput = document.getElementById("searchInput");
  const searchResults = document.getElementById("searchResults");
  const searchHint = document.getElementById("searchHint");
  const searchClose = document.getElementById("searchClose");
  const cartDrawer = document.getElementById("cartDrawer");
  const cartDrawerBackdrop = document.getElementById("cartDrawerBackdrop");
  const cartDrawerBody = document.getElementById("cartDrawerBody");
  const cartDrawerFoot = document.getElementById("cartDrawerFoot");
  const cartDrawerClose = document.getElementById("cartDrawerClose");
  const cartDrawerCount = document.getElementById("cartDrawerCount");
  const workerBanner = document.getElementById("workerBanner");
  const workerRetry = document.getElementById("workerRetry");
  const workerDismiss = document.getElementById("workerDismiss");
  const policyModal = document.getElementById("policyModal");
  const policyTitle = document.getElementById("policyTitle");
  const policyBody = document.getElementById("policyBody");
  const policyClose = document.getElementById("policyClose");
  const toast = document.getElementById("toast");

  let lastListingUrl = "#browse";
  let toastTimer = null;
  let toastHideTimer = null;
  let cartDrawerTimer = null;
  let workerAvailable = null;
  let workerBannerDismissed = false;
  let lastPolicyTrigger = null;
  let featuredRanks = null;
  let featuredSeed = null;
  let currentProduct = null;
  let galleryIndex = 0;
  let cart = [];
  let cartNote = "";
  let currentUser = null;
  let authReady = false;
  let authBusy = false;
  let authError = "";
  let newsletterChecked = loadNewsletterPreference();
  let accountTab = "orders";
  let addressFormOpen = false;
  let addresses = [];
  let accountDataError = "";
  let cartWriteTimer = null;
  let checkoutDraft = null;
  let checkoutBusy = false;
  let checkoutError = "";
  let checkoutSuccess = null;
  let checkoutAmountPaise = 0;
  let returnToCheckoutAfterAuth = false;
  let accountOrders = [];
  let ordersLoading = false;
  let ordersError = "";
  let ordersUnsubscribe = null;
  let catalogueUnsubscribe = null;
  let isAdmin = false;
  let adminEmail = "";
  let adminTab = "products";
  let adminProducts = [];
  let adminOrders = [];
  let adminLoading = false;
  let adminError = "";
  let adminNotice = "";
  let adminProductQuery = "";
  let adminProductFilter = "all";
  let adminProductPage = 1;
  let adminOrderQuery = "";
  let adminOrderStatus = "all";
  let adminOrderPage = 1;
  let adminSearchTimer = null;
  let returnToAdminAfterAuth = false;
  let invoiceOrder = null;
  const dropdowns = Array.from(document.querySelectorAll("[data-dropdown]"));
  const navDropdown = document.querySelector("[data-nav-dropdown]");
  const navScrim = document.getElementById("navScrim");
  const allProductsLink = document.getElementById("allProductsLink");
  const categoryMenu = document.getElementById("categoryMenu");

  // ---------- helpers ----------

  function formatPrice(price) {
    const value = Number(price) || 0;
    const whole = Number.isInteger(value);
    return value.toLocaleString("en-IN", {
      style: "currency",
      currency: "INR",
      minimumFractionDigits: whole ? 0 : 2,
      maximumFractionDigits: 2,
    });
  }

  function formatPaise(paise) {
    return formatPrice((Number(paise) || 0) / 100);
  }

  function cartEstimate() {
    const subtotalPaise = Math.round(cartTotal() * 100);
    const shippingPaise = Number.isInteger(storeSettings.shippingPaise)
      ? storeSettings.shippingPaise
      : 12000;
    return {
      subtotalPaise,
      shippingPaise,
      totalPaise: subtotalPaise + shippingPaise,
    };
  }

  function productStockBadge(product) {
    if (product.soldOut) {
      return '<span class="product-badge product-badge--sold">Sold out</span>';
    }
    if (product.madeToOrder) {
      return '<span class="product-badge product-badge--made">Made to order</span>';
    }
    if (Number.isInteger(product.stock) && product.stock > 0 && product.stock <= 5) {
      return `<span class="product-badge product-badge--low">Only ${product.stock} left</span>`;
    }
    return "";
  }

  function deliveryNoticeHTML(extraClass = "") {
    return `<p class="delivery-note${extraClass ? ` ${extraClass}` : ""}"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7h11v10H3zM14 10h4l3 3v4h-7z"></path><circle cx="7" cy="18" r="1.6"></circle><circle cx="18" cy="18" r="1.6"></circle></svg>${DELIVERY_NOTICE}</p>`;
  }

  function trackingHTML(tracking) {
    const value = String(tracking || "").trim();
    if (!value) return "";
    if (/^https?:\/\//i.test(value)) {
      return `<a href="${escapeHtml(value)}" target="_blank" rel="noopener noreferrer">Track shipment</a>`;
    }
    return `Tracking: ${escapeHtml(value)}`;
  }

  function setMeta(selector, value) {
    const element = document.querySelector(selector);
    if (element) element.setAttribute("content", value);
  }

  function absoluteAssetUrl(value) {
    const url = String(value || "").trim();
    if (!url) return DEFAULT_OG_IMAGE;
    if (/^https?:\/\//i.test(url)) return url;
    return `${SITE_URL}/${url.replace(/^\/+/, "")}`;
  }

  function clearProductSeo() {
    const canonical = document.getElementById("canonicalLink");
    if (canonical) canonical.href = `${SITE_URL}/`;
    setMeta('meta[name="description"]', DEFAULT_META_DESCRIPTION);
    setMeta('meta[property="og:title"]', "Craftopia — Resin Art & Supplies");
    setMeta('meta[property="og:description"]', DEFAULT_META_DESCRIPTION);
    setMeta('meta[property="og:url"]', `${SITE_URL}/`);
    setMeta('meta[property="og:image"]', DEFAULT_OG_IMAGE);
    setMeta('meta[name="twitter:title"]', "Craftopia — Resin Art & Supplies");
    setMeta('meta[name="twitter:description"]', DEFAULT_META_DESCRIPTION);
    setMeta('meta[name="twitter:image"]', DEFAULT_OG_IMAGE);
    const schema = document.getElementById("productSchema");
    if (schema) schema.textContent = "";
  }

  function setProductSeo(product) {
    const description = String(product.description || DEFAULT_META_DESCRIPTION)
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 160);
    const image = absoluteAssetUrl(Array.isArray(product.images) && product.images.length ? product.images[0] : product.image);
    const url = new URL(location.href);
    url.search = `?product=${encodeURIComponent(product.id)}`;
    url.hash = "";
    const productUrl = url.toString();

    const canonical = document.getElementById("canonicalLink");
    if (canonical) canonical.href = productUrl;
    setMeta('meta[name="description"]', description);
    setMeta('meta[property="og:title"]', `${product.name} — Craftopia`);
    setMeta('meta[property="og:description"]', description);
    setMeta('meta[property="og:url"]', productUrl);
    setMeta('meta[property="og:image"]', image);
    setMeta('meta[name="twitter:title"]', `${product.name} — Craftopia`);
    setMeta('meta[name="twitter:description"]', description);
    setMeta('meta[name="twitter:image"]', image);

    let schema = document.getElementById("productSchema");
    if (!schema) {
      schema = document.createElement("script");
      schema.type = "application/ld+json";
      schema.id = "productSchema";
      document.head.appendChild(schema);
    }
    schema.textContent = JSON.stringify({
      "@context": "https://schema.org",
      "@type": "Product",
      name: product.name,
      image: (Array.isArray(product.images) && product.images.length ? product.images : [product.image])
        .filter(Boolean)
        .map(absoluteAssetUrl),
      description: String(product.description || "").trim(),
      sku: product.id,
      brand: { "@type": "Brand", name: "Craftopia" },
      offers: {
        "@type": "Offer",
        url: productUrl,
        priceCurrency: "INR",
        price: Number(product.price) || 0,
        availability: product.soldOut
          ? "https://schema.org/OutOfStock"
          : "https://schema.org/InStock",
      },
    });
  }

  function productDescriptionHTML(text) {
    const source = String(text || "").trim();
    if (!source) return "";

    const [intro, ...rest] = source.split(/\s*How to customise:\s*/i);
    const paragraphs = intro
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => `<p>${escapeHtml(line)}</p>`)
      .join("");
    const how = rest.join(" ").trim();

    return `
      <div class="detail-description">
        ${paragraphs}
        ${how ? `<div class="detail-customise"><h2 class="detail-customise-title">How to customise</h2><p>${escapeHtml(how)}</p></div>` : ""}
      </div>
    `;
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (character) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[character]));
  }

  function productCard(product) {
    const [p1, p2, p3, p4] = product.palette;
    const media = product.image
      ? `<img class="product-photo" src="${escapeHtml(product.image)}" alt="${escapeHtml(product.name)}" loading="lazy" decoding="async">`
      : `<div class="product-art">${ICONS[product.art] || ICONS.art}</div>`;
    const kicker = product.subCategory
      ? `<p class="product-kicker">${escapeHtml(product.subCategory)}</p>`
      : "";

    return `
      <a class="product-card" href="?product=${encodeURIComponent(product.id)}">
        <div class="product-media${product.image ? " product-media--photo" : ""}" style="--p1:${p1};--p2:${p2};--p3:${p3};--p4:${p4};">
          ${media}
          ${productStockBadge(product)}
        </div>
        <div class="product-info">
          ${kicker}
          <h2 class="product-name">${escapeHtml(product.name)}</h2>
          <p class="product-price">${formatPrice(product.price)}</p>
        </div>
      </a>
    `;
  }

  function productDetailHTML(product) {
    const [p1, p2, p3, p4] = product.palette;
    const icon = ICONS[product.art] || ICONS.art;
    const unavailable = product.soldOut;
    const maxQuantity = product.madeToOrder ? 99 : Math.max(1, Number(product.stock) || 0);
    const images =
      Array.isArray(product.images) && product.images.length
        ? product.images
        : product.image
          ? [product.image]
          : [];
    const hasPhoto = images.length > 0;
    const hasGallery = images.length > 1;
    const mainImage = hasPhoto
      ? `<img class="product-detail-photo"${hasGallery ? ' id="galleryMainImage"' : ""} src="${escapeHtml(images[0])}" alt="${escapeHtml(product.name)}" decoding="async">`
      : `<div class="product-art product-art--large">${icon}</div>`;
    const galleryControls = hasGallery
      ? `
        <button class="product-gallery-arrow product-gallery-arrow--prev" type="button" data-gallery-prev aria-label="Previous sample image" disabled>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"></path></svg>
        </button>
        <button class="product-gallery-arrow product-gallery-arrow--next" type="button" data-gallery-next aria-label="Next sample image">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"></path></svg>
        </button>
        <span class="product-gallery-count" id="galleryCount" aria-live="polite">1 / ${images.length}</span>`
      : "";
    const thumbnails = hasGallery
      ? `<div class="product-gallery-thumbs" role="group" aria-label="Sample images of ${escapeHtml(product.name)}">
          ${images
            .map(
              (image, index) => `
                <button class="product-gallery-thumb${index === 0 ? " is-active" : ""}" type="button" data-gallery-index="${index}" aria-label="View sample image ${index + 1} of ${images.length}"${index === 0 ? ' aria-current="true"' : ""}>
                  <img src="${escapeHtml(image)}" alt="" loading="lazy" decoding="async">
                </button>
              `
            )
            .join("")}
        </div>`
      : "";
    const media = `
      <div class="product-detail-media${hasPhoto ? " product-detail-media--photo" : ""}" style="--p1:${p1};--p2:${p2};--p3:${p3};--p4:${p4};">
        ${mainImage}
        ${galleryControls}
        ${productStockBadge(product)}
      </div>`;
    const gallery = hasGallery ? `<div class="product-gallery">${media}${thumbnails}</div>` : media;
    const categoryLabel = product.subCategory
      ? `${product.category} · ${product.subCategory}`
      : "Craftopia";
    const note = product.madeToOrder
      ? "Made to order — crafted for you and shipped within 15 days."
      : "Fixed stock — ready to ship within 15 days.";

    return `
      ${gallery}

      <div class="product-detail-info">
        <p class="detail-vendor">${escapeHtml(categoryLabel)}</p>
        <h1 class="detail-title" id="productTitle" tabindex="-1">${escapeHtml(product.name)}</h1>
        <p class="detail-price">${formatPrice(product.price)}</p>
        <p class="detail-note${product.madeToOrder ? " detail-note--made" : ""}">${escapeHtml(note)}</p>
        ${deliveryNoticeHTML("delivery-note--detail")}
        ${
          product.soldOut
            ? '<p class="stock-note stock-note--sold">Sold out — currently unavailable.</p>'
            : !product.madeToOrder && Number.isInteger(product.stock) && product.stock > 0 && product.stock <= 5
              ? `<p class="stock-note stock-note--low">Only ${product.stock} left — order soon.</p>`
              : ""
        }

        <div class="quantity">
          <span class="quantity-label" id="quantityLabel">Quantity</span>
          <div class="quantity-control" role="group" aria-labelledby="quantityLabel">
            <button class="qty-button" type="button" data-qty="-1" aria-label="Decrease quantity" ${unavailable || state.quantity <= 1 ? "disabled" : ""}>−</button>
            <span class="qty-value" id="qtyValue" aria-live="polite">${state.quantity}</span>
            <button class="qty-button" type="button" data-qty="1" aria-label="Increase quantity" ${unavailable || state.quantity >= maxQuantity ? "disabled" : ""}>+</button>
          </div>
        </div>

        <div class="detail-actions">
          <button class="button button--outline" type="button" data-action="add-to-cart" ${unavailable ? "disabled" : ""}>Add to cart</button>
          <button class="button button--solid" type="button" data-action="buy-now" ${unavailable ? "disabled" : ""}>Buy it now</button>
        </div>

        <p class="cart-status" id="cartStatus" role="status" hidden>Added to cart. <a href="#cart">View cart</a></p>

        ${productDescriptionHTML(product.description)}

        <button class="share-button" type="button" data-action="share" aria-label="Share this product">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 16V4"></path>
            <path d="m7 9 5-5 5 5"></path>
            <path d="M5 14v5h14v-5"></path>
          </svg>
          <span class="share-label" aria-live="polite">Share</span>
        </button>
      </div>
    `;
  }

  function productGalleryImages() {
    if (!currentProduct) return [];
    if (Array.isArray(currentProduct.images) && currentProduct.images.length) {
      return currentProduct.images;
    }
    return currentProduct.image ? [currentProduct.image] : [];
  }

  function setGalleryIndex(index) {
    const images = productGalleryImages();
    if (images.length < 2) return;

    galleryIndex = Math.min(images.length - 1, Math.max(0, Number(index) || 0));

    const main = document.getElementById("galleryMainImage");
    if (main) {
      main.src = images[galleryIndex];
      main.alt = `${currentProduct.name} — sample ${galleryIndex + 1} of ${images.length}`;
    }

    const count = document.getElementById("galleryCount");
    if (count) count.textContent = `${galleryIndex + 1} / ${images.length}`;

    const thumbs = Array.from(productDetail.querySelectorAll("[data-gallery-index]"));
    let activeThumb = null;
    thumbs.forEach((thumb) => {
      const active = Number(thumb.dataset.galleryIndex) === galleryIndex;
      thumb.classList.toggle("is-active", active);
      if (active) {
        activeThumb = thumb;
        thumb.setAttribute("aria-current", "true");
      } else {
        thumb.removeAttribute("aria-current");
      }
    });

    const prev = productDetail.querySelector("[data-gallery-prev]");
    const next = productDetail.querySelector("[data-gallery-next]");
    if (prev) prev.disabled = galleryIndex === 0;
    if (next) next.disabled = galleryIndex === images.length - 1;
    if (activeThumb) activeThumb.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  // ---------- filtering / sorting ----------

  const FEATURED_SEED_KEY = "craftopia-featured-seed";

  function salesCountOf(product) {
    const value = Number(product.salesCount);
    return Number.isInteger(value) && value > 0 ? value : 0;
  }

  function getFeaturedSeed() {
    if (featuredSeed !== null) return featuredSeed;
    try {
      const stored = Number(sessionStorage.getItem(FEATURED_SEED_KEY));
      if (Number.isInteger(stored) && stored > 0) {
        featuredSeed = stored;
      } else {
        featuredSeed = Math.floor(Math.random() * 2147483647) + 1;
        sessionStorage.setItem(FEATURED_SEED_KEY, String(featuredSeed));
      }
    } catch {
      featuredSeed = 20261130;
    }
    return featuredSeed;
  }

  function hashString(value) {
    let hash = 2166136261;
    for (let index = 0; index < value.length; index += 1) {
      hash ^= value.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }

  function seededRandom(seed) {
    let rngState = seed >>> 0;
    return () => {
      rngState = (rngState + 0x6d2b79f5) >>> 0;
      let value = rngState;
      value = Math.imul(value ^ (value >>> 15), value | 1);
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffled(items, random) {
    const copy = [...items];
    for (let index = copy.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(random() * (index + 1));
      [copy[index], copy[swap]] = [copy[swap], copy[index]];
    }
    return copy;
  }

  function groupKeyFor(product) {
    return product.subSlug || product.category || "other";
  }

  function buildFeaturedRanks() {
    const ranks = new Map();
    const seed = getFeaturedSeed();
    let rank = 0;

    // Paid units always win: highest salesCount first.
    const bestSellers = PRODUCTS.filter((product) => salesCountOf(product) > 0).sort((a, b) => {
      const sales = salesCountOf(b) - salesCountOf(a);
      if (sales !== 0) return sales;
      return hashString(`${seed}:${a.id}`) - hashString(`${seed}:${b.id}`);
    });

    bestSellers.forEach((product) => {
      ranks.set(product.id, rank);
      rank += 1;
    });

    // Then round-robin one product per category/sub-category, so the rest of the
    // grid is a deterministic per-session mix instead of folder-by-folder runs.
    const grouped = new Map();
    PRODUCTS.filter((product) => salesCountOf(product) === 0).forEach((product) => {
      const key = groupKeyFor(product);
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(product);
    });

    const random = seededRandom(seed);
    const groupOrder = shuffled([...grouped.keys()], random);
    const queues = groupOrder.map((key) => shuffled(grouped.get(key), random));
    let cursor = 0;

    while (queues.some((queue) => queue.length > 0)) {
      const queue = queues[cursor % queues.length];
      if (queue.length > 0) {
        const product = queue.shift();
        ranks.set(product.id, rank);
        rank += 1;
      }
      cursor += 1;
    }

    return ranks;
  }

  function featuredRank(product) {
    if (!featuredRanks) featuredRanks = buildFeaturedRanks();
    return featuredRanks.get(product.id) ?? Number.MAX_SAFE_INTEGER;
  }

  function visibleProducts() {
    const filtered = PRODUCTS.filter((product) => {
      if (state.category && product.category !== state.category) return false;
      if (state.subCategory && product.subSlug !== state.subCategory) return false;

      if (state.availability === "in-stock" && product.soldOut) return false;
      if (state.availability === "sold-out" && !product.soldOut) return false;

      if (state.price === "under-100" && product.price >= 100) return false;
      if (state.price === "100-500" && (product.price < 100 || product.price > 500)) return false;
      if (state.price === "over-500" && product.price <= 500) return false;

      return true;
    });

    return filtered.sort((a, b) => {
      switch (state.sort) {
        case "alpha-asc":
          return a.name.localeCompare(b.name);
        case "alpha-desc":
          return b.name.localeCompare(a.name);
        case "price-asc":
          return a.price - b.price;
        case "price-desc":
          return b.price - a.price;
        case "newest":
          return b.addedAt.localeCompare(a.addedAt);
        case "featured":
          return featuredRank(a) - featuredRank(b);
        default:
          return b.addedAt.localeCompare(a.addedAt);
      }
    });
  }

  // ---------- rendering ----------

  function magazineSubcategories() {
    const seen = new Map();
    PRODUCTS.forEach((product) => {
      if (product.category !== MAGAZINE_CATEGORY) return;
      if (!product.subSlug || seen.has(product.subSlug)) return;
      seen.set(product.subSlug, {
        slug: product.subSlug,
        label: product.subCategory || product.subSlug,
      });
    });

    return Array.from(seen.values()).sort((a, b) => {
      const aIndex = MAGAZINE_SUB_ORDER.indexOf(a.slug);
      const bIndex = MAGAZINE_SUB_ORDER.indexOf(b.slug);
      if (aIndex !== -1 || bIndex !== -1) {
        return (aIndex === -1 ? 99 : aIndex) - (bIndex === -1 ? 99 : bIndex);
      }
      return a.label.localeCompare(b.label);
    });
  }

  function currentSubcategoryLabel() {
    if (!state.subCategory) return "";
    const sub = magazineSubcategories().find((entry) => entry.slug === state.subCategory);
    return sub ? sub.label : "";
  }

  function renderSubcategoryBar() {
    if (!subcategoryBar) return;

    if (state.category !== MAGAZINE_CATEGORY) {
      subcategoryBar.hidden = true;
      subcategoryBar.innerHTML = "";
      return;
    }

    const subcategories = magazineSubcategories();
    if (!subcategories.length) {
      subcategoryBar.hidden = true;
      subcategoryBar.innerHTML = "";
      return;
    }

    subcategoryBar.hidden = false;
    subcategoryBar.innerHTML = `
      <button class="subcategory-chip${state.subCategory ? "" : " is-selected"}" type="button" data-sub-slug="">All magazines</button>
      ${subcategories
        .map(
          (sub) => `
            <button class="subcategory-chip${state.subCategory === sub.slug ? " is-selected" : ""}" type="button" data-sub-slug="${escapeHtml(sub.slug)}">${escapeHtml(sub.label)}</button>
          `
        )
        .join("")}
    `;
  }

  function render() {
    const products = visibleProducts();
    const subLabel = currentSubcategoryLabel();

    collectionTitle.textContent = subLabel || state.category || "Products";
    count.textContent = `${products.length} product${products.length === 1 ? "" : "s"}`;
    renderSubcategoryBar();

    if (!products.length) {
      if (catalogState === "loading") {
        grid.innerHTML = '<p class="empty-state">Loading products…</p>';
      } else if (catalogState === "error") {
        grid.innerHTML = '<p class="empty-state">We couldn’t load the catalogue. Please refresh and try again.</p>';
      } else if (catalogState === "empty") {
        grid.innerHTML = '<p class="empty-state">The catalogue is empty right now. Please check back soon.</p>';
      } else {
        grid.innerHTML = '<p class="empty-state">Nothing here yet — try another filter.</p>';
      }
      return;
    }

    grid.innerHTML = products.map(productCard).join("");
  }

  function showCatalogueUnavailable(state) {
    PRODUCTS = [];
    catalogState = state;
    featuredRanks = null;
    cart = [];
    cartSyncPending = false;
    updateCartBadge();
    render();
    if (currentProduct && !productPage.hidden) {
      const updatedCurrent = PRODUCTS.find((entry) => entry.id === currentProduct.id);
      if (updatedCurrent) {
        currentProduct = updatedCurrent;
        renderRelatedProducts(updatedCurrent);
      }
    }
    if (!cartPage.hidden) renderCart();
    if (!checkoutPage.hidden) renderCheckout();
    if (!accountPage.hidden) renderAccountContent();
  }

  function mapProductEntry(entry) {
    const data = entry.data();
    const pricePaise = Number(data.pricePaise);
    if (!Number.isInteger(pricePaise) || pricePaise <= 0) return null;
    if (data.active === false) return null;

    const madeToOrder = data.madeToOrder === true;
    const stock = Number.isInteger(data.stock) && data.stock >= 0 ? data.stock : 0;
    const images = (Array.isArray(data.images)
      ? data.images.map(String).filter((image) => image.length > 0)
      : []).map((image) => driveImageUrl(image));
    const image = images[0] || driveImageUrl(String(data.image || ""));
    if (!images.length && image) images.push(image);

    return {
      id: entry.id,
      name: String(data.name || "Product"),
      price: pricePaise / 100,
      category: String(data.category || ""),
      subCategory: String(data.subCategory || ""),
      subSlug: String(data.subSlug || ""),
      addedAt: String(data.addedAt || ""),
      soldOut: !madeToOrder && (Boolean(data.soldOut) || stock === 0),
      stock: madeToOrder ? null : stock,
      madeToOrder,
      salesCount: Number.isInteger(data.salesCount) && data.salesCount > 0 ? data.salesCount : 0,
      description: String(data.description || ""),
      image,
      images,
      art: String(data.art || "art"),
      palette:
        Array.isArray(data.palette) && data.palette.length === 4
          ? data.palette.map(String)
          : ["#f1e9dd", "#dcc8ad", "#b89b74", "#faf6ef"],
    };
  }

  function staticCatalogueForOffline() {
    return STATIC_PRODUCTS.map((product) => {
      const images = (Array.isArray(product.images)
        ? product.images.map(String).filter(Boolean)
        : product.image
          ? [String(product.image)]
          : []).map((image) => driveImageUrl(image));
      const madeToOrder = product.madeToOrder === true;
      const stock = Number.isInteger(product.stock) && product.stock >= 0 ? product.stock : 0;
      return {
        ...product,
        price: Number(product.price) || 0,
        images,
        image: images[0] || String(product.image || ""),
        madeToOrder,
        stock: madeToOrder ? null : stock,
        soldOut: madeToOrder ? false : Boolean(product.soldOut) || stock === 0,
        salesCount: Number.isInteger(product.salesCount) && product.salesCount > 0 ? product.salesCount : 0,
        palette:
          Array.isArray(product.palette) && product.palette.length === 4
            ? product.palette.map(String)
            : ["#f1e9dd", "#dcc8ad", "#b89b74", "#faf6ef"],
      };
    }).filter((product) => product.price > 0);
  }

  function applyCatalogue(products) {
    if (!products.length) {
      showCatalogueUnavailable("empty");
      return;
    }

    PRODUCTS = products;
    renderCategoryMenu();
    featuredRanks = null;
    catalogState = "ready";
    cart = normalizeCartItems(cart);
    updateCartBadge();
    render();
    if (!cartPage.hidden) renderCart();
    if (!checkoutPage.hidden) renderCheckout();
    if (!accountPage.hidden) renderAccountContent();

    if (hasQueryRoute() || location.hash.startsWith("#product/")) {
      handleRoute();
    }

    if (currentUser && cartSyncPending) {
      cartSyncPending = false;
      syncCartForUser(currentUser);
    }
  }

  function useStaticCatalogue(reason) {
    const fallback = staticCatalogueForOffline();
    if (!fallback.length) {
      showCatalogueUnavailable(reason);
      return;
    }
    applyCatalogue(fallback);
  }

  function subscribeCatalogue() {
    if (catalogueUnsubscribe || typeof onSnapshot !== "function") return;
    try {
      catalogueUnsubscribe = onSnapshot(
        collection(db, "products"),
        (snapshot) => {
          const remote = snapshot.docs
            .map(mapProductEntry)
            .filter(Boolean)
            .sort((a, b) => b.addedAt.localeCompare(a.addedAt));
          if (remote.length) applyCatalogue(remote);
          else showCatalogueUnavailable("empty");
        },
        (error) => {
          console.warn("Live catalogue sync failed.", error);
          if (catalogState !== "ready") useStaticCatalogue("error");
        }
      );
    } catch (error) {
      console.warn("Could not subscribe to the live catalogue.", error);
    }
  }

  async function loadCatalogFromFirestore() {
    try {
      const snapshot = await getDocs(collection(db, "products"));
      const remote = snapshot.docs
        .map(mapProductEntry)
        .filter(Boolean)
        .sort((a, b) => b.addedAt.localeCompare(a.addedAt));
      applyCatalogue(remote);
    } catch (error) {
      console.warn("Could not load products from Firestore; using the local catalogue.", error);
      useStaticCatalogue("error");
    }
    subscribeCatalogue();
  }

  function showCollection() {
    closeSearch({ restoreFocus: false });
    closeCartDrawer({ restoreFocus: false });
    const wasOnDetailPage = !productPage.hidden || !cartPage.hidden || !checkoutPage.hidden;
    productPage.hidden = true;
    cartPage.hidden = true;
    checkoutPage.hidden = true;
    authPage.hidden = true;
    accountPage.hidden = true;
    document.body.classList.remove("auth-mode");
    productDetail.innerHTML = "";
    collectionSection.hidden = false;
    currentProduct = null;
    document.title = "Craftopia — Resin Art & Supplies";

    if (wasOnDetailPage) collectionTitle.focus({ preventScroll: true });
  }

  function showProduct(product) {
    closeNavMenu();
    closeDropdowns();
    closeSearch({ restoreFocus: false });
    closeCartDrawer({ restoreFocus: false });
    setActiveNav(null);
    state.quantity = 1;
    galleryIndex = 0;
    currentProduct = product;
    collectionSection.hidden = true;
    cartPage.hidden = true;
    checkoutPage.hidden = true;
    authPage.hidden = true;
    accountPage.hidden = true;
    document.body.classList.remove("auth-mode");
    productPage.hidden = false;
    productDetail.innerHTML = productDetailHTML(product);

    if (backLink) {
      const fallback =
        product.category === MAGAZINE_CATEGORY
          ? `?category=${MAGAZINE_SLUG}${product.subSlug ? `&sub=${encodeURIComponent(product.subSlug)}` : ""}`
          : "#browse";
      backLink.href = lastListingUrl !== "#browse" ? lastListingUrl : fallback;
    }

    document.title = `${product.name} — Craftopia`;
    setProductSeo(product);
    renderRelatedProducts(product);
    window.scrollTo({ top: 0, behavior: "auto" });

    const title = document.getElementById("productTitle");
    if (title) title.focus({ preventScroll: true });
  }

  function recommendationTokens(product) {
    const stopWords = new Set(["the", "and", "for", "with", "from", "this", "that", "your", "you", "our", "a", "an", "of", "to", "in", "on"]);
    return String(`${product.name || ""} ${product.category || ""} ${product.subCategory || ""}`)
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length > 2 && !stopWords.has(word));
  }

  function relatedProductsFor(product) {
    const currentTokens = new Set(recommendationTokens(product));
    return PRODUCTS
      .filter((candidate) => candidate.id !== product.id && !candidate.soldOut)
      .map((candidate) => {
        let score = 0;
        if (candidate.subCategory && candidate.subCategory === product.subCategory) score += 120;
        if (candidate.category === product.category) score += 55;
        const overlap = new Set(recommendationTokens(candidate).filter((word) => currentTokens.has(word))).size;
        score += overlap * 14;
        const priceRatio = Math.abs(candidate.price - product.price) / Math.max(product.price, 1);
        if (priceRatio <= 0.15) score += 18;
        else if (priceRatio <= 0.35) score += 8;
        if (candidate.madeToOrder === product.madeToOrder) score += 5;
        score += Math.min(Number(candidate.salesCount) || 0, 10);
        return { candidate, score, tie: hashString(`${product.id}:${candidate.id}`) };
      })
      .sort((a, b) => b.score - a.score || a.tie - b.tie)
      .slice(0, 4)
      .map((entry) => entry.candidate);
  }

  function renderRelatedProducts(product) {
    if (!relatedProducts || !product) return;
    const related = relatedProductsFor(product);
    if (related.length < 2) {
      relatedProducts.hidden = true;
      relatedProducts.innerHTML = "";
      return;
    }

    const category = product.category
      ? `?category=${encodeURIComponent(categorySlug(product.category))}`
      : "#browse";
    relatedProducts.hidden = false;
    relatedProducts.innerHTML = `
      <div class="related-head">
        <div>
          <p class="related-eyebrow">More from Craftopia</p>
          <h2 class="related-title" id="relatedProductsTitle">You might also like</h2>
        </div>
        <a class="related-link" href="${category}">View all</a>
      </div>
      <div class="related-grid">
        ${related.map(productCard).join("")}
      </div>
    `;
  }

  function productFromHash() {
    const match = location.hash.match(/^#product\/(.+)$/);
    if (!match) return null;

    let id;
    try {
      id = decodeURIComponent(match[1]);
    } catch {
      return null;
    }

    return PRODUCTS.find((product) => product.id === id) || null;
  }

  function queryRoute() {
    const params = new URLSearchParams(location.search);
    return {
      product: params.get("product"),
      category: params.get("category"),
      sub: params.get("sub"),
    };
  }

  function hasQueryRoute() {
    const route = queryRoute();
    return Boolean(route.product || route.category);
  }

  function listingUrl() {
    if (location.search) return location.search;
    return location.hash || "#browse";
  }

  function categorySlug(label) {
    return String(label || "")
      .toLowerCase()
      .replace(/&/g, "and")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  }

  function categoryMenuButtons() {
    return categoryMenu ? Array.from(categoryMenu.querySelectorAll("[data-category]")) : [];
  }

  function categoryFromSlug(slug) {
    if (!slug) return null;
    const normalized = String(slug).toLowerCase();
    if (normalized === MAGAZINE_SLUG) return MAGAZINE_CATEGORY;
    return categoryMenuButtons()
      .map((button) => button.dataset.category)
      .find((label) => label && categorySlug(label) === normalized) || null;
  }

  function syncCategoryButtons() {
    categoryMenuButtons().forEach((button) => {
      const category = button.dataset.category;
      const sub = button.dataset.subSlug || null;
      const selected =
        Boolean(state.category) &&
        category === state.category &&
        (sub ? state.subCategory === sub : !state.subCategory);
      button.classList.toggle("is-selected", selected);
    });
  }

  function renderCategoryMenu() {
    if (!categoryMenu) return;
    const panel = categoryMenu.querySelector(".nav-menu-panel");
    if (!panel) return;

    panel.querySelectorAll("[data-dynamic-category]").forEach((button) => button.remove());
    const staticCategories = new Set(
      [...panel.querySelectorAll("[data-category]:not([data-dynamic-category])")]
        .map((button) => String(button.dataset.category || "").toLowerCase())
        .filter(Boolean)
    );
    const staticSubSlugs = new Set(
      [...panel.querySelectorAll("[data-sub-slug]:not([data-dynamic-category])")]
        .map((button) => button.dataset.subSlug)
        .filter(Boolean)
    );

    let anchor = [...panel.querySelectorAll("[data-sub-slug]:not([data-dynamic-category])")].pop()
      || panel.querySelector('[data-category="Magazines"]');

    magazineSubcategories()
      .filter((sub) => !staticSubSlugs.has(sub.slug))
      .forEach((sub) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "nav-menu-item nav-menu-item--sub";
        button.dataset.category = MAGAZINE_CATEGORY;
        button.dataset.subSlug = sub.slug;
        button.dataset.dynamicCategory = "true";
        button.textContent = sub.label;
        if (anchor) {
          anchor.insertAdjacentElement("afterend", button);
          anchor = button;
        } else {
          panel.appendChild(button);
        }
      });

    const dynamicCategories = [...new Set(PRODUCTS.map((product) => product.category).filter(Boolean))]
      .filter((category) => !staticCategories.has(category.toLowerCase()))
      .sort((a, b) => a.localeCompare(b));

    dynamicCategories.forEach((category) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "nav-menu-item";
      button.dataset.category = category;
      button.dataset.dynamicCategory = "true";
      button.textContent = category;
      panel.appendChild(button);
    });

    syncCategoryButtons();
  }

  function openCategoryView(category, subSlug = null) {
    let resolvedSub = null;
    if (category === MAGAZINE_CATEGORY && subSlug) {
      resolvedSub =
        catalogState === "loading" || magazineSubcategories().some((sub) => sub.slug === subSlug)
          ? subSlug
          : null;
    }

    state.category = category;
    state.subCategory = resolvedSub;
    state.view = "all-products";
    showCollection();
    setActiveNav("all-products");
    syncCategoryButtons();
    lastListingUrl = listingUrl();
    render();
  }

  function applyQueryRoute() {
    const route = queryRoute();
    if (!route.product && !route.category) return false;

    if (route.product) {
      const product = PRODUCTS.find((entry) => entry.id === route.product);
      if (product) {
        showProduct(product);
        return true;
      }

      // Keep a shared ?product= link intact while the catalogue is loading.
      if (catalogState === "loading") {
        showCollection();
        collectionTitle.textContent = "Products";
        grid.innerHTML = '<p class="empty-state">Loading products…</p>';
        return true;
      }

      history.replaceState(null, "", `${location.pathname}#browse`);
      lastListingUrl = "#browse";
      return false;
    }

    const category = categoryFromSlug(route.category);
    if (!category) {
      if (catalogState === "loading") {
        showCollection();
        collectionTitle.textContent = "Products";
        grid.innerHTML = '<p class="empty-state">Loading products…</p>';
        return true;
      }
      history.replaceState(null, "", `${location.pathname}#browse`);
      lastListingUrl = "#browse";
      return false;
    }

    openCategoryView(category, route.sub || null);
    return true;
  }

  function handleRoute() {
    clearProductSeo();
    if (location.hash !== "#admin" && adminPage) adminPage.hidden = true;

    if (location.hash === "#admin") {
      if (location.search) {
        history.replaceState(null, "", `${location.pathname}#admin`);
      }
      showAdmin();
      return;
    }

    // Hash views win and drop any product/category query, so moving between
    // the storefront and cart/account always leaves a clean address bar.
    if (location.hash === "#checkout" || location.hash === "#account" || location.hash === "#cart") {
      if (location.search) {
        history.replaceState(null, "", `${location.pathname}${location.hash}`);
      }
      if (location.hash === "#checkout") showCheckout();
      else if (location.hash === "#account") showAccount();
      else showCart();
      return;
    }

    if (applyQueryRoute()) return;

    const product = productFromHash();
    if (product) {
      showProduct(product);
      return;
    }

    if (location.hash.startsWith("#product/")) {
      if (catalogState === "loading") return; // keep the deep link until data loads
      history.replaceState(null, "", `${location.pathname}#browse`);
    }

    applyView(viewFromHash());
  }

  function updateQuantity() {
    const value = document.getElementById("qtyValue");
    if (!value) return;

    value.textContent = state.quantity;

    const minus = productDetail.querySelector('[data-qty="-1"]');
    const plus = productDetail.querySelector('[data-qty="1"]');
    const maxQuantity = currentProduct?.madeToOrder
      ? 99
      : Math.max(1, Number(currentProduct?.stock) || 1);
    if (minus) minus.disabled = state.quantity <= 1;
    if (plus) plus.disabled = state.quantity >= maxQuantity;
  }

  function productShareUrl(product) {
    const url = new URL(location.href);
    url.search = `?product=${encodeURIComponent(product.id)}`;
    url.hash = "";
    return url.toString();
  }

  async function copyToClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }

    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-1000px";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();

    let copied = false;
    try {
      copied = document.execCommand("copy");
    } catch {
      copied = false;
    }
    area.remove();
    return copied;
  }

  function showToast(message) {
    if (!toast) return;

    toast.textContent = message;
    toast.hidden = false;
    toast.classList.remove("is-visible");
    requestAnimationFrame(() => toast.classList.add("is-visible"));

    clearTimeout(toastTimer);
    clearTimeout(toastHideTimer);
    toastTimer = setTimeout(() => {
      toast.classList.remove("is-visible");
      toastHideTimer = setTimeout(() => {
        toast.hidden = true;
      }, 220);
    }, 2200);
  }

  async function shareProduct() {
    if (!currentProduct) return;
    const url = productShareUrl(currentProduct);

    try {
      const copied = await copyToClipboard(url);
      showToast(copied ? "Link copied!" : "Couldn't copy the link");
    } catch {
      showToast("Couldn't copy the link");
    }
  }

  // ---------- search ----------

  function searchMatches(product, query) {
    return [product.name, product.category, product.subCategory, product.description]
      .join(" ")
      .toLowerCase()
      .includes(query);
  }

  function searchScore(product, query) {
    const name = product.name.toLowerCase();
    if (name.startsWith(query)) return 0;
    if (name.includes(query)) return 1;
    if (product.category.toLowerCase().includes(query)) return 2;
    if (product.subCategory.toLowerCase().includes(query)) return 3;
    return 4;
  }

  function renderSearchResults(rawQuery = "") {
    if (!searchResults || !searchHint) return;
    const query = rawQuery.trim().toLowerCase();

    if (!query) {
      searchResults.innerHTML = "";
      searchHint.hidden = false;
      searchHint.textContent =
        PRODUCTS.length > 0
          ? "Try “anniversary”, “birthday”, “keychain”, or “magazine”."
          : "The catalogue is still loading…";
      return;
    }

    const matches = PRODUCTS.filter((product) => searchMatches(product, query)).sort((a, b) => {
      const score = searchScore(a, query) - searchScore(b, query);
      if (score !== 0) return score;
      const sales = salesCountOf(b) - salesCountOf(a);
      if (sales !== 0) return sales;
      return a.name.localeCompare(b.name);
    });

    if (!matches.length) {
      searchResults.innerHTML = "";
      searchHint.hidden = false;
      searchHint.textContent = `No products match “${query}”. Try a different word.`;
      return;
    }

    const visible = matches.slice(0, 10);
    searchResults.innerHTML = visible
      .map((product) => {
        const [p1, p2, p3, p4] = product.palette;
        const icon = ICONS[product.art] || ICONS.art;
        const thumb = product.image
          ? `<img class="search-result-photo" src="${escapeHtml(product.image)}" alt="" loading="lazy">`
          : `<span class="product-art product-art--thumb">${icon}</span>`;
        const meta = product.subCategory
          ? `${escapeHtml(product.category)} · ${escapeHtml(product.subCategory)}`
          : escapeHtml(product.category || "Craftopia");
        return `
          <a class="search-result" href="?product=${encodeURIComponent(product.id)}" data-search-result>
            <span class="search-result-thumb${product.image ? " search-result-thumb--photo" : ""}" style="--p1:${p1};--p2:${p2};--p3:${p3};--p4:${p4};">
              ${thumb}
            </span>
            <span class="search-result-info">
              <span class="search-result-name">${escapeHtml(product.name)}</span>
              <span class="search-result-meta">${meta}</span>
            </span>
            <span class="search-result-price">${formatPrice(product.price)}</span>
          </a>
        `;
      })
      .join("");

    searchHint.hidden = false;
    searchHint.textContent =
      matches.length > visible.length
        ? `Showing ${visible.length} of ${matches.length} matches — keep typing to narrow it down.`
        : `${matches.length} match${matches.length === 1 ? "" : "es"}.`;
  }

  function openSearch() {
    if (!searchOverlay || !searchInput) return;
    closeCartDrawer({ restoreFocus: false });
    searchOverlay.hidden = false;
    document.body.classList.add("search-open");
    if (searchToggle) searchToggle.setAttribute("aria-expanded", "true");
    renderSearchResults(searchInput.value);
    searchInput.focus();
    searchInput.select();
  }

  function closeSearch({ restoreFocus = true } = {}) {
    if (!searchOverlay || searchOverlay.hidden) return;
    searchOverlay.hidden = true;
    document.body.classList.remove("search-open");
    if (searchToggle) {
      searchToggle.setAttribute("aria-expanded", "false");
      if (restoreFocus) searchToggle.focus();
    }
  }

  // ---------- policies ----------

  const WHATSAPP_LINK = '<a href="https://wa.me/918474074978" target="_blank" rel="noopener">8474074978</a>';

  const POLICIES = {
    refund: {
      title: "Refund policy",
      body: `
        <p>Every Craftopia piece is made by hand, and our magazines are personalised to order. That changes how returns work.</p>
        <h3>Custom magazines</h3>
        <p>Magazines are produced from the photos and words you send us. Once production has started, a personalised magazine cannot be cancelled or refunded. If it arrives damaged or the print is wrong, message us within 48 hours of delivery with photos and we will reprint it or refund it.</p>
        <h3>Ready-made pieces</h3>
        <p>Unused ready-made items can be returned within 7 days of delivery in their original packaging. Return shipping is paid by the customer unless the item arrived damaged or incorrect.</p>
        <h3>Starting a return</h3>
        <p>Message ${WHATSAPP_LINK} with your order number and photos. Approved refunds go back to the original payment method through Razorpay, usually within 5–7 business days.</p>
      `,
    },
    shipping: {
      title: "Shipping",
      body: `
        <p>We ship across India from Craftopia Studio.</p>
        <h3>Ready-made pieces</h3>
        <p>Dispatched in 2–4 business days. Delivery is usually 3–7 business days after dispatch, depending on your pin code.</p>
        <h3>Custom magazines</h3>
        <p>Made to order. After checkout, share your photos and details on WhatsApp. We confirm the layout with you, then print and dispatch within 5–7 business days of your approval.</p>
        <h3>Tracking and charges</h3>
        <p>Tracking is shared on WhatsApp and email once the parcel leaves the studio. Shipping is calculated at checkout; for remote pin codes we confirm any courier surcharge on WhatsApp before dispatch.</p>
      `,
    },
    privacy: {
      title: "Privacy policy",
      body: `
        <p>Craftopia collects only what we need to make and deliver your order.</p>
        <h3>What we collect</h3>
        <ul>
          <li>Your Google account name and email when you sign in</li>
          <li>Delivery addresses you save</li>
          <li>Cart contents and order details</li>
          <li>The photos and messages you send us for a custom magazine</li>
        </ul>
        <h3>How we use it</h3>
        <p>To prepare your order, arrange delivery, answer support messages, and keep the records required by law. We do not sell your data.</p>
        <h3>Where it lives</h3>
        <p>Account, cart, and order data are stored in Google Firebase/Firestore. Payments are processed by Razorpay; card details never reach Craftopia. Photos shared on WhatsApp are used only for your magazine and can be deleted after the order is complete on request.</p>
        <h3>Your choices</h3>
        <p>Message ${WHATSAPP_LINK} to correct or delete your account data. Some order records may be kept for tax and accounting.</p>
      `,
    },
    terms: {
      title: "Terms of service",
      body: `
        <p>By ordering from Craftopia you agree to these terms.</p>
        <h3>Orders and pricing</h3>
        <p>Prices are in INR. We may cancel and refund an order if a product becomes unavailable or a price was listed in error.</p>
        <h3>Custom magazines</h3>
        <p>You confirm that you have permission to use the photos and text you send. We may decline content that is unlawful or infringing. Layouts are confirmed on WhatsApp before printing; small colour variations are normal for print.</p>
        <h3>Payments</h3>
        <p>Payments are handled by Razorpay. The Valentine’s Love Magazine is prepaid only. Craftopia never stores card details.</p>
        <h3>Liability</h3>
        <p>Our liability is limited to the value of the order. We are not responsible for courier delays outside our control.</p>
        <p>These terms are governed by the laws of India.</p>
      `,
    },
    legal: {
      title: "Legal notice",
      body: `
        <p>Craftopia is a small-batch resin art and keepsake magazine studio based in India.</p>
        <p><strong>Business:</strong> Craftopia<br>
        <strong>Studio:</strong> Craftopia Studio, India<br>
        <strong>Contact:</strong> WhatsApp ${WHATSAPP_LINK}</p>
        <p>All product names, designs, and magazine layouts are the property of Craftopia. Photos supplied by customers remain theirs; we use them only to produce the ordered keepsake.</p>
        <p>For legal correspondence, message us on WhatsApp and we will share the registered address.</p>
      `,
    },
    contact: {
      title: "Contact information",
      body: `
        <p>We are a small studio and reply fastest on WhatsApp.</p>
        <p><strong>WhatsApp:</strong> ${WHATSAPP_LINK}<br>
        <strong>Instagram:</strong> <a href="https://instagram.com/craftopia_by_khushi" target="_blank" rel="noopener">@craftopia_by_khushi</a><br>
        <strong>Pickup:</strong> Craftopia Studio — ready-made pieces are usually ready in 1 hour; custom magazines are made to order.</p>
        <p>For an existing order, include your order number in the message.</p>
      `,
    },
  };

  function openPolicy(key) {
    const policy = POLICIES[key];
    if (!policy || !policyModal) return;
    if (policyTitle) policyTitle.textContent = policy.title;
    if (policyBody) policyBody.innerHTML = policy.body;
    policyModal.hidden = false;
    document.body.classList.add("policy-open");
    if (policyClose) policyClose.focus();
  }

  function closePolicy() {
    if (!policyModal || policyModal.hidden) return;
    policyModal.hidden = true;
    document.body.classList.remove("policy-open");
    if (lastPolicyTrigger) {
      lastPolicyTrigger.focus();
      lastPolicyTrigger = null;
    }
  }

  // ---------- cart ----------

  function normalizeCartItems(rawItems) {
    if (!Array.isArray(rawItems)) return [];

    const merged = new Map();
    rawItems.forEach((entry) => {
      if (!entry || typeof entry.id !== "string") return;
      // Keep saved IDs while the catalogue is loading so a real cart survives
      // the initial read. Once resolved, products outside the catalogue drop.
      if (catalogState !== "loading" && !PRODUCTS.some((product) => product.id === entry.id)) {
        return;
      }

      const quantity = Math.min(99, Math.max(1, Math.floor(Number(entry.quantity) || 1)));
      merged.set(entry.id, Math.min(99, (merged.get(entry.id) || 0) + quantity));
    });

    return Array.from(merged, ([id, quantity]) => ({ id, quantity }));
  }

  function mergeCartItems(first, second) {
    const merged = new Map();

    [...first, ...second].forEach((entry) => {
      if (!entry) return;
      merged.set(entry.id, Math.min(99, (merged.get(entry.id) || 0) + entry.quantity));
    });

    return Array.from(merged, ([id, quantity]) => ({ id, quantity }));
  }

  function loadCart() {
    try {
      const raw = localStorage.getItem(CART_KEY);
      if (!raw) return [];
      return normalizeCartItems(JSON.parse(raw));
    } catch {
      return [];
    }
  }

  function saveCart() {
    if (currentUser) {
      writeUserCart();
      return;
    }

    try {
      localStorage.setItem(CART_KEY, JSON.stringify(cart));
    } catch {
      // Storage can be unavailable; the in-memory cart still works.
    }
  }

  function loadCartNote() {
    try {
      return (localStorage.getItem(CART_NOTE_KEY) || "").slice(0, 500);
    } catch {
      return "";
    }
  }

  function saveCartNote() {
    if (currentUser) {
      const uid = currentUser.uid;
      clearTimeout(cartWriteTimer);
      cartWriteTimer = setTimeout(() => {
        if (currentUser && currentUser.uid === uid) writeUserCart();
      }, 500);
      return;
    }

    try {
      localStorage.setItem(CART_NOTE_KEY, cartNote);
    } catch {
      // Ignore storage failures.
    }
  }

  function cartDocRef(uid) {
    return doc(db, "users", uid, "cart", "current");
  }

  function writeUserCart() {
    if (!currentUser) return;

    setDoc(
      cartDocRef(currentUser.uid),
      {
        items: cart,
        note: cartNote.slice(0, 500),
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    ).catch((error) => {
      console.error("Couldn't save cart to Firestore:", error);
    });
  }

  async function syncCartForUser(user) {
    if (catalogState === "empty" || catalogState === "error") return;

    let guestNote = "";

    try {
      guestNote = localStorage.getItem(CART_NOTE_KEY) || "";
    } catch {
      guestNote = "";
    }

    const guestCart = loadCart();
    let remoteCart = [];
    let remoteNote = "";

    try {
      const snapshot = await getDoc(cartDocRef(user.uid));
      if (snapshot.exists()) {
        const data = snapshot.data();
        remoteCart = normalizeCartItems(data.items);
        remoteNote = typeof data.note === "string" ? data.note.slice(0, 500) : "";
      }
    } catch (error) {
      console.error("Couldn't load cart from Firestore:", error);
    }

    if (!currentUser || currentUser.uid !== user.uid) return;
    if (catalogState === "empty" || catalogState === "error") return;

    cart = normalizeCartItems(mergeCartItems(remoteCart, guestCart));
    cartNote = guestNote || remoteNote;
    updateCartBadge();
    if (!cartPage.hidden) renderCart();
    if (!checkoutPage.hidden) renderCheckout();

    if (guestCart.length || guestNote) {
      try {
        await setDoc(
          cartDocRef(user.uid),
          {
            items: cart,
            note: cartNote.slice(0, 500),
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );

        localStorage.removeItem(CART_KEY);
        localStorage.removeItem(CART_NOTE_KEY);
      } catch (error) {
        console.error("Couldn't merge the guest cart into Firestore:", error);
      }
    }
  }

  function cartQuantity() {
    return cart.reduce((sum, entry) => sum + entry.quantity, 0);
  }

  function cartTotal() {
    return cart.reduce((sum, entry) => {
      const product = PRODUCTS.find((item) => item.id === entry.id);
      return product ? sum + product.price * entry.quantity : sum;
    }, 0);
  }

  function updateCartBadge() {
    if (!cartCountEl || !bagLink) return;

    const quantity = cartQuantity();
    cartCountEl.textContent = quantity > 99 ? "99+" : String(quantity);
    cartCountEl.hidden = quantity === 0;
    bagLink.setAttribute(
      "aria-label",
      quantity === 0 ? "Cart" : `Cart, ${quantity} item${quantity === 1 ? "" : "s"}`
    );

    renderCartDrawer();
  }

  function addToCart(productId, quantity) {
    const product = PRODUCTS.find((item) => item.id === productId);
    if (!product || product.soldOut) return;
    const maxQuantity = product.madeToOrder ? 99 : Math.max(1, Number(product.stock) || 0);
    const addQuantity = Math.min(maxQuantity, Math.max(1, Number(quantity) || 1));
    const existing = cart.find((entry) => entry.id === productId);

    if (existing) {
      existing.quantity = Math.min(maxQuantity, existing.quantity + addQuantity);
    } else {
      cart.push({ id: productId, quantity: addQuantity });
    }

    saveCart();
    updateCartBadge();
  }

  function updateCartQuantity(productId, delta) {
    const entry = cart.find((item) => item.id === productId);
    if (!entry) return;

    const product = PRODUCTS.find((item) => item.id === productId);
    const maxQuantity = product
      ? product.madeToOrder
        ? 99
        : Math.max(1, Number(product.stock) || 0)
      : 99;

    entry.quantity = Math.min(maxQuantity, Math.max(1, entry.quantity + delta));
    saveCart();
    updateCartBadge();
    renderCart();
  }

  function removeFromCart(productId) {
    cart = cart.filter((entry) => entry.id !== productId);
    saveCart();
    updateCartBadge();
    renderCart();
  }

  function cartItemHTML(entry) {
    const product = PRODUCTS.find((item) => item.id === entry.id);
    if (!product) return "";

    const [p1, p2, p3, p4] = product.palette;
    const icon = ICONS[product.art] || ICONS.art;
    const name = escapeHtml(product.name);
    const productHref = `?product=${encodeURIComponent(product.id)}`;
    const thumb = product.image
      ? `<img class="cart-thumb-photo" src="${escapeHtml(product.image)}" alt="">`
      : `<span class="product-art product-art--thumb">${icon}</span>`;

    return `
      <div class="cart-item">
        <a class="cart-thumb${product.image ? " cart-thumb--photo" : ""}" href="${productHref}" style="--p1:${p1};--p2:${p2};--p3:${p3};--p4:${p4};" aria-label="View ${name}">
          ${thumb}
        </a>
        <div class="cart-product-info">
          <a class="cart-product-name" href="${productHref}">${name}</a>
          <p class="cart-product-price">${formatPrice(product.price)}</p>
        </div>
        <div class="cart-qty">
          <div class="quantity-control quantity-control--cart" role="group" aria-label="Quantity for ${name}">
            <button class="qty-button" type="button" data-cart-qty="-1" data-id="${product.id}" aria-label="Decrease quantity for ${name}" ${entry.quantity <= 1 ? "disabled" : ""}>−</button>
            <span class="qty-value" aria-live="polite">${entry.quantity}</span>
            <button class="qty-button" type="button" data-cart-qty="1" data-id="${product.id}" aria-label="Increase quantity for ${name}" ${entry.quantity >= 99 ? "disabled" : ""}>+</button>
          </div>
        </div>
        <button class="cart-remove" type="button" data-remove="${product.id}" aria-label="Remove ${name} from cart">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M4 7h16"></path>
            <path d="M9 7V4h6v3"></path>
            <path d="M6 7l1 13h10l1-13"></path>
            <path d="M10 11v5"></path>
            <path d="M14 11v5"></path>
          </svg>
        </button>
        <p class="cart-line-total">${formatPrice(product.price * entry.quantity)}</p>
      </div>
    `;
  }

  function renderCart() {
    if (!cart.length) {
      cartContent.innerHTML = `
        <div class="cart-empty">
          <p class="cart-empty-title">Your cart is empty.</p>
          <p class="cart-empty-copy">Pieces you add will show up here.</p>
          <a class="button button--outline cart-empty-button" href="#browse">Continue shopping</a>
        </div>
      `;
      return;
    }

    cartContent.innerHTML = `
      <div class="cart-table">
        <div class="cart-table-head">
          <span class="cart-head-product">Product</span>
          <span>Quantity</span>
          <span></span>
          <span class="cart-head-total">Total</span>
        </div>
        <div class="cart-items">
          ${cart.map(cartItemHTML).join("")}
        </div>
        <div class="cart-footer">
          <div class="cart-instructions">
            <label class="cart-instructions-label" for="orderInstructions">Order special instructions</label>
            <textarea id="orderInstructions" rows="4" maxlength="500">${escapeHtml(cartNote)}</textarea>
          </div>
          <div class="cart-summary">
            <div class="cart-total-row">
              <span>Subtotal</span>
              <span>${formatPaise(cartEstimate().subtotalPaise)}</span>
            </div>
            <div class="cart-total-row">
              <span>Shipping</span>
              <span>${formatPaise(cartEstimate().shippingPaise)}</span>
            </div>
            <div class="cart-total-row cart-total-row--grand">
              <span>Estimated total</span>
              <span>${formatPaise(cartEstimate().totalPaise)}</span>
            </div>
            <p class="cart-tax-note">${DELIVERY_NOTICE}. Final prices are confirmed at checkout.</p>
            <button class="button button--solid cart-checkout" type="button" data-action="checkout">Check out</button>
          </div>
        </div>
      </div>
    `;
  }

  function cartDrawerItemHTML(entry) {
    const product = PRODUCTS.find((item) => item.id === entry.id);
    if (!product) return "";

    const [p1, p2, p3, p4] = product.palette;
    const icon = ICONS[product.art] || ICONS.art;
    const name = escapeHtml(product.name);
    const href = `?product=${encodeURIComponent(product.id)}`;
    const thumb = product.image
      ? `<img class="cart-drawer-photo" src="${escapeHtml(product.image)}" alt="" loading="lazy">`
      : `<span class="product-art product-art--thumb">${icon}</span>`;

    return `
      <div class="cart-drawer-item">
        <a class="cart-drawer-thumb${product.image ? " cart-drawer-thumb--photo" : ""}" href="${href}" style="--p1:${p1};--p2:${p2};--p3:${p3};--p4:${p4};" aria-label="View ${name}">
          ${thumb}
        </a>
        <div class="cart-drawer-item-main">
          <a class="cart-drawer-item-name" href="${href}">${name}</a>
          <p class="cart-drawer-item-price">${formatPrice(product.price)}</p>
          <div class="cart-drawer-item-actions">
            <div class="quantity-control quantity-control--drawer" role="group" aria-label="Quantity for ${name}">
              <button class="qty-button" type="button" data-cart-qty="-1" data-id="${product.id}" aria-label="Decrease quantity for ${name}" ${entry.quantity <= 1 ? "disabled" : ""}>−</button>
              <span class="qty-value" aria-live="polite">${entry.quantity}</span>
              <button class="qty-button" type="button" data-cart-qty="1" data-id="${product.id}" aria-label="Increase quantity for ${name}" ${entry.quantity >= 99 ? "disabled" : ""}>+</button>
            </div>
            <button class="cart-drawer-remove" type="button" data-remove="${product.id}" aria-label="Remove ${name} from bag">Remove</button>
          </div>
        </div>
        <p class="cart-drawer-item-total">${formatPrice(product.price * entry.quantity)}</p>
      </div>
    `;
  }

  function renderCartDrawer() {
    if (!cartDrawerBody || !cartDrawerFoot) return;

    const quantity = cartQuantity();
    if (cartDrawerCount) cartDrawerCount.textContent = quantity ? `(${quantity})` : "";

    if (!cart.length) {
      cartDrawerBody.innerHTML = `
        <div class="cart-drawer-empty">
          <p class="cart-drawer-empty-title">Your bag is empty.</p>
          <p class="cart-drawer-empty-copy">Pieces and keepsakes you add will show up here.</p>
          <a class="button button--outline" href="#browse" data-close-drawer>Continue shopping</a>
        </div>
      `;
      cartDrawerFoot.innerHTML = "";
      return;
    }

    cartDrawerBody.innerHTML = `<div class="cart-drawer-items">${cart.map(cartDrawerItemHTML).join("")}</div>`;
    const estimate = cartEstimate();
    cartDrawerFoot.innerHTML = `
      <div class="cart-drawer-subtotal"><span>Subtotal</span><span>${formatPaise(estimate.subtotalPaise)}</span></div>
      <div class="cart-drawer-line"><span>Shipping</span><span>${formatPaise(estimate.shippingPaise)}</span></div>
      <div class="cart-drawer-total"><span>Estimated total</span><span>${formatPaise(estimate.totalPaise)}</span></div>
      <p class="cart-drawer-note">${DELIVERY_NOTICE}</p>
      <button class="button button--solid cart-drawer-checkout" type="button" data-drawer-action="checkout">Proceed to Checkout</button>
      <a class="cart-drawer-view" href="#cart">View full cart</a>
    `;
  }

  function openCartDrawer() {
    if (!cartDrawer || !cartDrawerBackdrop) return;

    closeSearch({ restoreFocus: false });
    closeNavMenu();
    closeDropdowns();
    clearTimeout(cartDrawerTimer);
    renderCartDrawer();
    cartDrawer.hidden = false;
    cartDrawerBackdrop.hidden = false;
    document.body.classList.add("cart-drawer-open");
    cartDrawer.setAttribute("aria-hidden", "false");
    requestAnimationFrame(() => {
      cartDrawer.classList.add("is-open");
      cartDrawerBackdrop.classList.add("is-open");
    });
    if (cartDrawerClose) cartDrawerClose.focus();
  }

  function closeCartDrawer({ restoreFocus = true } = {}) {
    if (!cartDrawer || cartDrawer.hidden) return;

    cartDrawer.classList.remove("is-open");
    cartDrawerBackdrop.classList.remove("is-open");
    cartDrawer.setAttribute("aria-hidden", "true");
    document.body.classList.remove("cart-drawer-open");
    clearTimeout(cartDrawerTimer);
    cartDrawerTimer = setTimeout(() => {
      cartDrawer.hidden = true;
      cartDrawerBackdrop.hidden = true;
    }, 240);
    if (restoreFocus && bagLink) bagLink.focus();
  }

  function proceedToCheckout() {
    closeCartDrawer({ restoreFocus: false });
    goToHash("#checkout");
  }

  function showCart() {
    closeNavMenu();
    closeDropdowns();
    closeSearch({ restoreFocus: false });
    closeCartDrawer({ restoreFocus: false });
    currentProduct = null;
    collectionSection.hidden = true;
    productPage.hidden = true;
    checkoutPage.hidden = true;
    authPage.hidden = true;
    accountPage.hidden = true;
    document.body.classList.remove("auth-mode");
    productDetail.innerHTML = "";
    cartPage.hidden = false;
    renderCart();
    document.title = "Your cart — Craftopia";
    navLinks.forEach((link) => {
      link.classList.remove("is-active");
      link.removeAttribute("aria-current");
    });
    window.scrollTo({ top: 0, behavior: "auto" });
    if (cartTitle) cartTitle.focus({ preventScroll: true });
  }

  function showCheckout() {
    closeNavMenu();
    closeDropdowns();
    closeSearch({ restoreFocus: false });
    closeCartDrawer({ restoreFocus: false });
    currentProduct = null;
    collectionSection.hidden = true;
    productPage.hidden = true;
    cartPage.hidden = true;
    authPage.hidden = true;
    accountPage.hidden = true;
    checkoutPage.hidden = false;
    document.body.classList.remove("auth-mode");
    document.title = "Checkout — Craftopia";
    checkoutError = "";
    checkoutBusy = false;
    checkoutSuccess = null;
    navLinks.forEach((link) => {
      link.classList.remove("is-active");
      link.removeAttribute("aria-current");
    });
    window.scrollTo({ top: 0, behavior: "auto" });
    renderCheckout();
    if (checkoutTitle) checkoutTitle.focus({ preventScroll: true });
  }

  // ---------- account (Firebase Google Sign-In) ----------

  const GOOGLE_ICON = `
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
    </svg>
  `;

  function loadNewsletterPreference() {
    try {
      return localStorage.getItem(NEWSLETTER_KEY) === "true";
    } catch {
      return false;
    }
  }

  function saveNewsletterPreference() {
    try {
      localStorage.setItem(NEWSLETTER_KEY, String(newsletterChecked));
    } catch {
      // Ignore storage failures.
    }
  }

  function updateProfileLink() {
    if (!profileLink) return;

    if (currentUser) {
      const email = currentUser.email || "Google account";
      profileLink.setAttribute("aria-label", `Account — signed in as ${email}`);
      profileLink.title = email;
    } else {
      profileLink.setAttribute("aria-label", "Sign in");
      profileLink.title = "Sign in";
    }
  }

  function updateAuthTitle() {
    document.title = currentUser ? "Your account — Craftopia" : "Sign in — Craftopia";
  }

  function googleAuthErrorMessage(error) {
    switch (error?.code) {
      case "auth/popup-closed-by-user":
      case "auth/cancelled-popup-request":
        return "Google sign-in was cancelled.";
      case "auth/popup-blocked":
        return "Your browser blocked the sign-in popup. Allow popups for this site and try again.";
      case "auth/unauthorized-domain":
        return "This domain isn't authorized for Google sign-in. Add it under Firebase Authentication → Settings → Authorized domains.";
      case "auth/operation-not-allowed":
        return "Google sign-in isn't enabled in Firebase. Enable it under Authentication → Sign-in method.";
      case "auth/network-request-failed":
        return "Network error. Check your connection and try again.";
      case "auth/account-exists-with-different-credential":
        return "An account already exists with this email using a different sign-in method.";
      default:
        return "Couldn't sign in with Google. Please try again.";
    }
  }

  function renderAuth() {
    if (!authReady) {
      authPanel.innerHTML = `
        <div class="auth-loading" role="status">
          <span class="auth-spinner" aria-hidden="true"></span>
          Checking sign-in…
        </div>
      `;
      return;
    }

    authPanel.innerHTML = `
      <h1 class="auth-title" id="authTitle" tabindex="-1">Sign in</h1>
      <p class="auth-subtitle">Sign in or create an account</p>
      <div class="auth-google">
        <button class="google-button" type="button" id="googleSignIn" ${authBusy ? "disabled" : ""}>
          ${GOOGLE_ICON}
          <span>${authBusy ? "Connecting…" : "Continue with Google"}</span>
        </button>
      </div>
      ${authError ? `<p class="auth-error" role="alert">${escapeHtml(authError)}</p>` : ""}
      <label class="auth-check">
        <input type="checkbox" id="authNewsletter" ${newsletterChecked ? "checked" : ""}>
        <span>Email me with news and offers</span>
      </label>
      <p class="auth-terms">By continuing, you agree to our <button class="auth-link" type="button" title="Terms page coming soon">Terms of service</button></p>
    `;

    const title = document.getElementById("authTitle");
    if (title) title.focus({ preventScroll: true });
  }

  function showAccount() {
    closeNavMenu();
    closeDropdowns();
    closeSearch({ restoreFocus: false });
    closeCartDrawer({ restoreFocus: false });
    currentProduct = null;
    collectionSection.hidden = true;
    productPage.hidden = true;
    productDetail.innerHTML = "";
    cartPage.hidden = true;
    checkoutPage.hidden = true;
    document.body.classList.add("auth-mode");
    authError = "";
    window.scrollTo({ top: 0, behavior: "auto" });

    if (authReady && currentUser) {
      authPage.hidden = true;
      accountPage.hidden = false;
      accountTab = "orders";
      addressFormOpen = false;
      accountDataError = "";
      updateAccountTitle();
      renderAccount();
      loadOrders();
      return;
    }

    accountPage.hidden = true;
    authPage.hidden = false;
    updateAuthTitle();
    renderAuth();
  }

  async function handleGoogleSignIn() {
    if (authBusy) return;

    authBusy = true;
    authError = "";
    renderAuth();

    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error) {
      authBusy = false;
      authError = googleAuthErrorMessage(error);
      renderAuth();
    }
  }

  async function handleSignOut() {
    if (authBusy) return;

    authBusy = true;
    authError = "";
    if (!accountPage.hidden) renderAccountContent();
    else renderAuth();

    try {
      await signOut(auth);
    } catch {
      authBusy = false;
      authError = "Couldn't sign out. Please try again.";
      if (!accountPage.hidden) renderAccountContent();
      else renderAuth();
    }
  }

  const PIN_ICON = `
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"></path>
      <circle cx="12" cy="10" r="2.5"></circle>
    </svg>
  `;

  function updateAccountTitle() {
    document.title = accountTab === "profile" ? "Profile — Craftopia" : "Orders — Craftopia";
  }

  function addressesCollection(uid) {
    return collection(db, "users", uid, "addresses");
  }

  async function loadAddressesFromFirestore(uid) {
    try {
      const snapshot = await getDocs(addressesCollection(uid));

      if (!currentUser || currentUser.uid !== uid) return;

      addresses = snapshot.docs.map((entry) => ({ id: entry.id, ...entry.data() }));
      addresses.sort((a, b) => {
        const aTime =
          a.createdAt && typeof a.createdAt.toMillis === "function" ? a.createdAt.toMillis() : 0;
        const bTime =
          b.createdAt && typeof b.createdAt.toMillis === "function" ? b.createdAt.toMillis() : 0;
        return aTime - bTime;
      });

      accountDataError = "";
      if (!accountPage.hidden && accountTab === "profile") renderAccountContent();
      if (!checkoutPage.hidden) {
        if (!checkoutDraft || (!checkoutDraft.fullName && !checkoutDraft.phone && !checkoutDraft.address)) {
          checkoutDraft = null;
        }
        renderCheckout();
      }
    } catch (error) {
      console.error("Couldn't load addresses from Firestore:", error);
      if (!currentUser || currentUser.uid !== uid) return;

      accountDataError = "Couldn't load your saved addresses. Check your Firestore rules.";
      if (!accountPage.hidden && accountTab === "profile") renderAccountContent();
    }
  }

  async function saveAddressFromForm(form) {
    if (!currentUser) return;

    const data = new FormData(form);
    const address = {
      fullName: String(data.get("fullName") || "").trim(),
      phone: String(data.get("phone") || "").trim(),
      address: String(data.get("address") || "").trim(),
      city: String(data.get("city") || "").trim(),
      pin: String(data.get("pin") || "").trim(),
    };

    if (!address.fullName || !address.address || !address.city || !address.pin) return;

    const uid = currentUser.uid;

    try {
      await addDoc(addressesCollection(uid), {
        ...address,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      if (!currentUser || currentUser.uid !== uid) return;

      addressFormOpen = false;
      accountDataError = "";
      await loadAddressesFromFirestore(uid);
    } catch (error) {
      console.error("Couldn't save address to Firestore:", error);
      accountDataError = "Couldn't save the address. Check your Firestore rules and try again.";
      renderAccountContent();
    }
  }

  async function removeAddress(addressId) {
    if (!currentUser) return;

    const uid = currentUser.uid;

    try {
      await deleteDoc(doc(db, "users", uid, "addresses", addressId));

      if (!currentUser || currentUser.uid !== uid) return;

      addresses = addresses.filter((address) => address.id !== addressId);
      accountDataError = "";
      renderAccountContent();
    } catch (error) {
      console.error("Couldn't remove address from Firestore:", error);
      accountDataError = "Couldn't remove the address. Check your Firestore rules and try again.";
      renderAccountContent();
    }
  }

  async function syncUserProfile(user) {
    try {
      const ref = doc(db, "users", user.uid);
      const snapshot = await getDoc(ref);
      const profile = {
        email: user.email || "",
        displayName: user.displayName || "",
        photoURL: user.photoURL || "",
        updatedAt: serverTimestamp(),
      };

      if (snapshot.exists()) {
        await setDoc(ref, profile, { merge: true });
      } else {
        await setDoc(ref, { ...profile, createdAt: serverTimestamp() });
      }
    } catch (error) {
      console.error("Couldn't sync profile to Firestore:", error);
      if (!currentUser || currentUser.uid !== user.uid) return;

      accountDataError = "Couldn't save your profile. Check your Firestore rules.";
      if (!accountPage.hidden && accountTab === "profile") renderAccountContent();
    }
  }

  function addressHTML(address) {
    return `
      <div class="account-address-item">
        <div>
          <strong>${escapeHtml(address.fullName)}</strong>
          <p>${escapeHtml(address.address)}, ${escapeHtml(address.city)} ${escapeHtml(address.pin)}</p>
          ${address.phone ? `<p>${escapeHtml(address.phone)}</p>` : ""}
        </div>
        <button class="account-address-remove" type="button" data-remove-address="${escapeHtml(address.id)}">Remove</button>
      </div>
    `;
  }

  function orderStatusLabel(status) {
    switch (status) {
      case "paid":
        return "Paid";
      case "failed":
      case "payment_failed":
        return "Payment failed";
      case "expired":
        return "Expired";
      case "cancelled":
        return "Cancelled";
      case "pending_payment":
      default:
        return "Payment pending";
    }
  }

  function formatOrderDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleDateString("en-IN", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  }

  function fulfillmentStatusLabel(status) {
    return {
      processing: "Processing / Crafting",
      shipped: "Shipped",
      delivered: "Delivered",
    }[status] || "Processing / Crafting";
  }

  function orderCardHTML(order) {
    const itemCount = (order.items || []).reduce(
      (sum, item) => sum + (Number(item.quantity) || 0),
      0
    );
    const totalPaise = Number(order.totalPaise);
    const status = String(order.status || "pending_payment");
    const safeStatus = ["paid", "failed", "payment_failed", "expired", "cancelled", "pending_payment"].includes(
      status
    )
      ? status
      : "pending_payment";
    const id = escapeHtml(String(order.id || "").slice(0, 8));
    const fulfillment = String(order.fulfillmentStatus || "processing");
    const tracking = String(order.trackingNumber || "").trim();

    return `
      <article class="account-order">
        <div class="account-order-head">
          <span class="account-order-id">Order #${id}</span>
          <span class="account-order-status account-order-status--${safeStatus}">
            ${escapeHtml(orderStatusLabel(status))}
          </span>
        </div>
        <p class="account-order-meta">
          ${escapeHtml(formatOrderDate(order.createdAt))} · ${itemCount} item${itemCount === 1 ? "" : "s"}
        </p>
        <p class="account-order-total">
          ${Number.isFinite(totalPaise) ? formatPrice(totalPaise / 100) : "—"}
        </p>
        <div class="account-order-fulfillment">
          <span class="fulfillment-badge fulfillment-badge--${escapeHtml(fulfillment)}">${escapeHtml(fulfillmentStatusLabel(fulfillment))}</span>
          ${tracking ? `<span class="account-order-tracking">${trackingHTML(tracking)}</span>` : ""}
        </div>
        ${deliveryNoticeHTML("delivery-note--order")}
        <div class="account-order-actions">
          <button class="account-small-button" type="button" data-action="view-invoice" data-order-id="${escapeHtml(String(order.id || ""))}">View invoice</button>
        </div>
      </article>
    `;
  }

  function timestampToIso(value) {
    if (typeof value === "string") return value;
    if (value && typeof value.toDate === "function") return value.toDate().toISOString();
    return "";
  }

  function mapOrderDoc(entry) {
    const data = entry.data();
    return {
      id: entry.id,
      status: data.status,
      items: data.items || [],
      subtotalPaise: data.subtotalPaise,
      shippingPaise: data.shippingPaise,
      totalPaise: data.totalPaise,
      currency: data.currency,
      shippingAddress: data.shippingAddress,
      note: data.note || "",
      fulfillmentStatus: data.fulfillmentStatus || "processing",
      trackingNumber: data.trackingNumber || "",
      createdAt: timestampToIso(data.createdAt),
      paidAt: data.paidAt ? timestampToIso(data.paidAt) : null,
      updatedAt: timestampToIso(data.updatedAt),
    };
  }

  function stopOrdersListener() {
    if (ordersUnsubscribe) {
      ordersUnsubscribe();
      ordersUnsubscribe = null;
    }
  }

  function startOrdersListener(uid) {
    stopOrdersListener();
    if (!uid || typeof onSnapshot !== "function") return;
    try {
      ordersUnsubscribe = onSnapshot(
        query(collection(db, "orders"), where("userId", "==", uid)),
        (snapshot) => {
          if (!currentUser || currentUser.uid !== uid) return;
          accountOrders = snapshot.docs
            .map(mapOrderDoc)
            .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
          ordersLoading = false;
          ordersError = "";
          if (!accountPage.hidden && accountTab === "orders") renderAccountContent();
        },
        (error) => {
          console.warn("Live order updates are unavailable; using the API order list.", error);
        }
      );
    } catch (error) {
      console.warn("Could not subscribe to live orders.", error);
    }
  }

  async function loadOrders() {
    if (!currentUser) return;

    if (!API_CONFIGURED) {
      ordersLoading = false;
      ordersError = "Order history will appear once the checkout backend is configured.";
      if (!accountPage.hidden && accountTab === "orders") renderAccountContent();
      return;
    }

    const uid = currentUser.uid;
    startOrdersListener(uid);
    ordersLoading = true;
    ordersError = "";
    if (!accountPage.hidden && accountTab === "orders") renderAccountContent();

    try {
      const data = await apiFetch("/orders");
      if (!currentUser || currentUser.uid !== uid) return;
      accountOrders = Array.isArray(data.orders) ? data.orders : [];
    } catch (error) {
      if (!currentUser || currentUser.uid !== uid) return;
      ordersError = error.message || "Couldn't load your orders.";
    } finally {
      if (currentUser && currentUser.uid === uid) {
        ordersLoading = false;
        if (!accountPage.hidden && accountTab === "orders") renderAccountContent();
      }
    }
  }

  function ordersHTML() {
    const tiles = PRODUCTS.slice(0, 4)
      .map((product) => {
        const [p1, p2, p3, p4] = product.palette;
        const icon = ICONS[product.art] || ICONS.art;
        const media = product.image
          ? `<img class="account-collage-photo" src="${escapeHtml(product.image)}" alt="">`
          : `<span class="product-art product-art--collage">${icon}</span>`;
        return `
          <div class="account-collage-tile${product.image ? " account-collage-tile--photo" : ""}" style="--p1:${p1};--p2:${p2};--p3:${p3};--p4:${p4};">
            ${media}
          </div>
        `;
      })
      .join("");

    const ordersMarkup = ordersLoading
      ? '<p class="account-orders-status">Loading orders…</p>'
      : ordersError
        ? `<p class="account-orders-status account-orders-error" role="alert">${escapeHtml(ordersError)}</p>`
        : accountOrders.length
          ? `
            <div class="account-orders">
              <h2 class="account-orders-title">Your orders</h2>
              <div class="account-order-list">${accountOrders.map(orderCardHTML).join("")}</div>
            </div>
          `
          : "";

    const checkoutFlash = checkoutSuccess
      ? `<div class="account-success" role="status">
           <div class="account-success-copy">
             <strong class="account-success-title">Payment confirmed</strong>
             <span>Order #${escapeHtml(String(checkoutSuccess.orderId).slice(0, 8))}${Number.isFinite(checkoutSuccess.totalPaise) ? ` · ${formatPrice(checkoutSuccess.totalPaise / 100)}` : ""} is confirmed. Your invoice is available on the order card below.</span>
             ${deliveryNoticeHTML("delivery-note--success")}
           </div>
           <button class="account-success-close" type="button" data-action="dismiss-checkout-success" aria-label="Dismiss confirmation">×</button>
         </div>`
      : "";

    return `
      ${checkoutFlash}
      <div class="account-card account-welcome">
        <div class="account-welcome-head">
          <div>
            <h2 class="account-welcome-title">Welcome</h2>
            <p class="account-welcome-copy">Ready to shop?</p>
          </div>
          <a class="account-shop-now" href="#browse">Shop now</a>
        </div>
        <div class="account-collage" aria-hidden="true">${tiles}</div>
      </div>
      ${ordersMarkup}
    `;
  }

  function profileHTML() {
    const email = escapeHtml((currentUser && currentUser.email) || "Google account");

    const addressList = addresses.length
      ? `<div class="account-address-list">${addresses.map(addressHTML).join("")}</div>`
      : `
        <div class="account-row">
          <span class="account-row-left">
            <span class="account-icon-circle">${PIN_ICON}</span>
            <span>No addresses added</span>
          </span>
        </div>
      `;

    const addressForm = addressFormOpen
      ? `
        <form class="account-address-form" id="addressForm">
          <div class="account-form-grid">
            <label>Full name<input name="fullName" required autocomplete="name" maxlength="80"></label>
            <label>Phone<input name="phone" autocomplete="tel" maxlength="20"></label>
            <label class="account-form-wide">Address<input name="address" required autocomplete="street-address" maxlength="200"></label>
            <label>City<input name="city" required autocomplete="address-level2" maxlength="80"></label>
            <label>PIN code<input name="pin" required inputmode="numeric" autocomplete="postal-code" maxlength="10"></label>
          </div>
          <div class="account-form-actions">
            <button class="account-small-button account-small-button--dark" type="submit">Save address</button>
            <button class="account-text-button" type="button" id="cancelAddressButton">Cancel</button>
          </div>
        </form>
      `
      : "";

    return `
      <div class="account-section">
        <div class="account-section-head">
          <h2 class="account-section-title">Contact</h2>
          <button class="account-small-button" type="button" id="editContactButton">Edit</button>
        </div>
        <div class="account-row">
          <span class="account-row-label">Email</span>
          <span class="account-row-value">${email}</span>
        </div>
        <p class="account-inline-note" id="contactNote" hidden>Your email is managed by your Google account.</p>
      </div>

      <div class="account-section">
        <div class="account-section-head">
          <h2 class="account-section-title">Addresses</h2>
          <button class="account-small-button" type="button" id="addAddressButton">Add</button>
        </div>
        ${addressList}
        ${addressForm}
        <p class="account-address-note">Addresses are saved to your account.</p>
      </div>

      ${accountDataError ? `<p class="account-inline-note" role="alert">${escapeHtml(accountDataError)}</p>` : ""}
      ${authError ? `<p class="account-inline-note" role="alert">${escapeHtml(authError)}</p>` : ""}

      <div class="account-section account-danger">
        <h2 class="account-section-title">Delete account</h2>
        <p class="account-danger-copy">Permanently delete your Craftopia profile, saved addresses and cart, then sign out. Order records are kept for fulfilment and tax purposes.</p>
        <button class="account-danger-button" type="button" id="deleteAccountButton">Delete account</button>
      </div>

      <div class="account-actions">
        <button class="account-signout" type="button" id="signOutButton" ${authBusy ? "disabled" : ""}>${authBusy ? "Signing out…" : "Sign out"}</button>
        <button class="account-signout-all" type="button" id="signOutAllButton">Sign out of all devices</button>
      </div>
      <p class="account-notice" id="accountNotice" hidden></p>
    `;
  }

  function renderAccountContent() {
    accountContent.innerHTML = accountTab === "profile" ? profileHTML() : ordersHTML();
  }

  function renderAccount() {
    accountTabs.forEach((button) => {
      const isActive = button.dataset.accountTab === accountTab;
      button.classList.toggle("is-active", isActive);
      if (isActive) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });

    renderAccountContent();
  }

  function selectAccountTab(tab) {
    accountTab = tab === "profile" ? "profile" : "orders";
    addressFormOpen = false;
    updateAccountTitle();
    renderAccount();

    if (accountTab === "orders") loadOrders();
  }


  // ---------- order invoices ----------

  function invoiceHTML(order) {
    const address = order.shippingAddress || {};
    const items = Array.isArray(order.items) ? order.items : [];
    const subtotalPaise = Number(order.subtotalPaise) || 0;
    const shippingPaise = Number(order.shippingPaise) || 0;
    const totalPaise = Number(order.totalPaise) || subtotalPaise + shippingPaise;
    const fulfillment = String(order.fulfillmentStatus || "processing");
    const tracking = String(order.trackingNumber || "").trim();
    const addressLines = [address.address, address.city, address.pin]
      .filter(Boolean)
      .map((line) => escapeHtml(String(line)))
      .join("<br>");

    return `
      <div class="invoice-summary">
        <div>
          <span class="invoice-label">Order</span>
          <strong>#${escapeHtml(String(order.id || ""))}</strong>
        </div>
        <div>
          <span class="invoice-label">Placed</span>
          <strong>${escapeHtml(formatOrderDate(order.createdAt))}</strong>
        </div>
        <div>
          <span class="invoice-label">Payment</span>
          <strong>${escapeHtml(orderStatusLabel(order.status || "pending_payment"))}</strong>
        </div>
      </div>
      <div class="invoice-parties">
        <div>
          <span class="invoice-label">Ship to</span>
          <strong>${escapeHtml(String(address.fullName || ""))}</strong><br>
          ${addressLines}
          ${address.phone ? `<br>${escapeHtml(String(address.phone))}` : ""}
        </div>
        <div>
          <span class="invoice-label">Fulfilment</span>
          <strong>${escapeHtml(fulfillmentStatusLabel(fulfillment))}</strong>
          ${tracking ? `<br><span class="invoice-tracking">${trackingHTML(tracking)}</span>` : ""}
        </div>
      </div>
      <table class="invoice-table">
        <thead><tr><th>Item</th><th>Qty</th><th>Amount</th></tr></thead>
        <tbody>
          ${items.map((item) => `
            <tr>
              <td>${escapeHtml(String(item.name || "Product"))}</td>
              <td>${Number(item.quantity) || 0}</td>
              <td>${formatPrice((Number(item.lineTotalPaise) || 0) / 100)}</td>
            </tr>
          `).join("")}
        </tbody>
      </table>
      <div class="invoice-totals">
        <div><span>Subtotal</span><span>${formatPaise(subtotalPaise)}</span></div>
        <div><span>Shipping</span><span>${formatPaise(shippingPaise)}</span></div>
        <div class="invoice-grand"><span>${order.status === "paid" ? "Total paid" : "Total"}</span><span>${formatPaise(totalPaise)}</span></div>
      </div>
      ${deliveryNoticeHTML("delivery-note--invoice")}
      ${order.note ? `<p class="invoice-note"><span class="invoice-label">Note</span> ${escapeHtml(String(order.note))}</p>` : ""}
    `;
  }

  function openInvoice(orderId) {
    const order = accountOrders.find((entry) => entry.id === orderId);
    if (!order || !invoiceModal || !invoiceBody) return;
    invoiceOrder = order;
    invoiceBody.innerHTML = invoiceHTML(order);
    invoiceModal.hidden = false;
    document.body.classList.add("invoice-open");
    if (invoiceClose) invoiceClose.focus();
  }

  function closeInvoice() {
    if (!invoiceModal) return;
    invoiceModal.hidden = true;
    invoiceOrder = null;
    document.body.classList.remove("invoice-open");
  }

  // ---------- account deletion ----------

  async function deleteAccount() {
    if (!currentUser || authBusy) return;
    const confirmed = window.confirm(
      "Delete your Craftopia account data? This removes your profile, saved addresses and cart, then signs you out. Your order records are kept for fulfilment and tax."
    );
    if (!confirmed) return;

    authBusy = true;
    authError = "";
    accountDataError = "";
    renderAccountContent();

    try {
      await apiFetch("/account", {
        method: "DELETE",
        body: JSON.stringify({ addressIds: addresses.map((address) => address.id) }),
      });

      cart = [];
      cartNote = "";
      addresses = [];
      accountOrders = [];
      checkoutSuccess = null;
      stopOrdersListener();
      try {
        localStorage.removeItem(CART_KEY);
        localStorage.removeItem(CART_NOTE_KEY);
      } catch {
        // Storage can be unavailable; the signed-out state still clears memory.
      }
      updateCartBadge();
      await signOut(auth);
      goToHash("#browse");
      showToast("Your Craftopia account data has been deleted.");
    } catch (error) {
      authBusy = false;
      accountDataError = error.message || "Couldn't delete your account data.";
      renderAccountContent();
    }
  }

  // ---------- admin ----------

  function updateAdminLink() {
    if (adminLink) adminLink.hidden = !isAdmin;
  }

  async function refreshAdminStatus() {
    if (!currentUser || !API_CONFIGURED) {
      isAdmin = false;
      updateAdminLink();
      return;
    }
    try {
      const data = await apiFetch("/admin/me");
      isAdmin = Boolean(data.admin);
      adminEmail = String(data.email || currentUser.email || "");
    } catch (error) {
      console.warn("Could not check admin access.", error);
      isAdmin = false;
    }
    updateAdminLink();
  }

  function showAdmin() {
    closeNavMenu();
    closeDropdowns();
    closeSearch({ restoreFocus: false });
    closeCartDrawer({ restoreFocus: false });
    currentProduct = null;
    collectionSection.hidden = true;
    productPage.hidden = true;
    productDetail.innerHTML = "";
    cartPage.hidden = true;
    checkoutPage.hidden = true;
    accountPage.hidden = true;
    authPage.hidden = true;
    document.body.classList.add("auth-mode");
    window.scrollTo({ top: 0, behavior: "auto" });

    if (!authReady || !currentUser) {
      returnToAdminAfterAuth = true;
      adminPage.hidden = true;
      authPage.hidden = false;
      updateAuthTitle();
      renderAuth();
      return;
    }

    adminPage.hidden = false;
    adminNotice = "";
    adminError = "";
    adminEmailEl.textContent = adminEmail || currentUser.email || "";
    document.title = "Admin — Craftopia";

    refreshAdminStatus().then(() => {
      if (!currentUser || !adminPage || adminPage.hidden) return;
      if (!isAdmin) {
        adminContent.innerHTML = `
          <div class="admin-denied">
            <h2>Admin access required</h2>
            <p>This account (${escapeHtml(currentUser.email || "signed-in user")}) is not on the Craftopia admin list.</p>
            <a class="button button--outline" href="#account">Back to account</a>
          </div>
        `;
        return;
      }
      adminEmailEl.textContent = adminEmail || currentUser.email || "";
      renderAdmin();
      loadAdminData();
    });
  }

  function renderAdmin() {
    adminTabs.forEach((button) => {
      const active = button.dataset.adminTab === adminTab;
      button.classList.toggle("is-active", active);
      if (active) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });

    const ordersTab = adminTabs.find((button) => button.dataset.adminTab === "orders");
    if (ordersTab) {
      const paidCount = adminOrders.filter((order) => order.status === "paid").length;
      ordersTab.innerHTML = `Orders${paidCount ? `<span class="admin-tab-badge">${paidCount}</span>` : ""}`;
    }

    if (adminNoticeEl) {
      adminNoticeEl.textContent = adminNotice || "";
      adminNoticeEl.hidden = !adminNotice;
    }

    if (adminLoading) {
      adminContent.innerHTML = '<p class="admin-status">Loading store data…</p>';
      return;
    }
    if (adminError) {
      adminContent.innerHTML = `<div class="admin-error" role="alert">${escapeHtml(adminError)}<button class="button button--outline" type="button" data-admin-reload>Try again</button></div>`;
      return;
    }

    adminContent.innerHTML = adminTab === "orders" ? adminOrdersHTML() : adminProductsHTML();
  }

  async function loadAdminData() {
    if (!currentUser || !isAdmin) return;
    adminLoading = true;
    adminError = "";
    renderAdmin();
    try {
      const [productsData, ordersData] = await Promise.all([
        apiFetch("/admin/products"),
        apiFetch("/admin/orders"),
      ]);
      adminProducts = Array.isArray(productsData.products) ? productsData.products : [];
      adminOrders = Array.isArray(ordersData.orders) ? ordersData.orders : [];
    } catch (error) {
      adminError = error.message || "Couldn't load store data.";
    } finally {
      adminLoading = false;
      renderAdmin();
    }
  }

  const ADMIN_PAGE_SIZE = 10;

  function driveImageUrl(value) {
    const url = String(value || "").trim();
    if (!url) return "";
    if (/^https?:\/\/lh3\.googleusercontent\.com\/d\//i.test(url)) return url;
    if (!/drive\.google\.com/i.test(url)) return url;
    const fileMatch = url.match(/\/file\/d\/([A-Za-z0-9_-]+)/);
    const idMatch = url.match(/[?&]id=([A-Za-z0-9_-]+)/);
    const driveId = fileMatch?.[1] || idMatch?.[1];
    return driveId ? `https://lh3.googleusercontent.com/d/${driveId}=w2000` : url;
  }

  function normaliseAdminImageUrls(raw) {
    const values = Array.isArray(raw) ? raw : String(raw || "").split(/[\n,]+/);
    return [...new Set(
      values
        .map(driveImageUrl)
        .map((url) => url.trim())
        .filter((url) => /^(https?:\/\/|assets\/)/i.test(url))
    )].slice(0, 20);
  }

  const CLOUDINARY_CLOUD_NAME = "w21tmmau";
  const CLOUDINARY_UPLOAD_PRESET = "products";
  const CLOUDINARY_UPLOAD_URL = `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`;

  function setAdminUploadStatus(form, message, state = "") {
    const status = form?.querySelector("[data-admin-upload-status]");
    if (!status) return;
    status.textContent = message;
    status.classList.toggle("is-error", state === "error");
    status.classList.toggle("is-success", state === "success");
    status.classList.toggle("is-uploading", state === "uploading");
  }

  function uploadCloudinaryImage(file, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", CLOUDINARY_UPLOAD_URL);
      xhr.upload.addEventListener("progress", (event) => {
        if (event.lengthComputable && typeof onProgress === "function") {
          onProgress(Math.round((event.loaded / event.total) * 100));
        }
      });
      xhr.onload = () => {
        let data = null;
        try {
          data = JSON.parse(xhr.responseText);
        } catch {
          data = null;
        }
        if (xhr.status >= 200 && xhr.status < 300 && data?.secure_url) {
          resolve(String(data.secure_url));
          return;
        }
        reject(new Error(data?.error?.message || `Cloudinary upload failed (HTTP ${xhr.status}).`));
      };
      xhr.onerror = () => reject(new Error("Could not reach Cloudinary. Check your connection and try again."));
      const formData = new FormData();
      formData.append("file", file);
      formData.append("upload_preset", CLOUDINARY_UPLOAD_PRESET);
      xhr.send(formData);
    });
  }

  async function handleAdminImageUploads(input) {
    const form = input.closest("form");
    const textarea = form?.querySelector('textarea[name="images"]');
    const preview = form?.querySelector(".admin-image-preview");
    if (!form || !textarea) return;

    const files = Array.from(input.files || []).filter((file) => file.type.startsWith("image/"));
    if (!files.length) {
      setAdminUploadStatus(form, "Choose an image file (JPG, PNG, WebP, etc.).", "error");
      input.value = "";
      return;
    }

    input.disabled = true;
    form.classList.add("admin-uploading");
    let images = normaliseAdminImageUrls(textarea.value);
    let uploaded = 0;
    const failures = [];

    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      const label = `Uploading ${index + 1}/${files.length}: ${file.name}`;
      setAdminUploadStatus(form, `${label} — 0%`, "uploading");
      try {
        const url = await uploadCloudinaryImage(file, (percent) => {
          setAdminUploadStatus(form, `${label} — ${percent}%`, "uploading");
        });
        images = [...images.filter((image) => image !== url), url];
        textarea.value = images.join("\n");
        updateAdminImagePreview(preview, images);
        uploaded += 1;
      } catch (error) {
        failures.push(`${file.name}: ${error.message}`);
      }
    }

    form.classList.remove("admin-uploading");
    input.disabled = false;
    input.value = "";
    if (failures.length) {
      setAdminUploadStatus(
        form,
        `${uploaded} uploaded; ${failures.length} failed. ${failures[0]}${failures.length > 1 ? " Check the other files too." : ""}`,
        "error"
      );
    } else {
      setAdminUploadStatus(
        form,
        `${uploaded} image${uploaded === 1 ? "" : "s"} uploaded. Set a cover or remove any you do not want, then save.`,
        "success"
      );
    }
  }

  function adminProductImages(product) {
    if (Array.isArray(product.images) && product.images.length) {
      return product.images.map(String).filter(Boolean);
    }
    return product.image ? [String(product.image)] : [];
  }

  function adminImagePreviewHTML(raw) {
    const urls = normaliseAdminImageUrls(raw);
    if (!urls.length) {
      return '<p class="admin-hint">Paste direct image URLs, one per line. The first image becomes the cover.</p>';
    }
    const photoPages = urls.filter((url) => /photos\.app\.goo\.gl|photos\.google\.com/i.test(url));
    const incompleteCloudinary = urls.filter((url) => {
      if (!/res\.cloudinary\.com\/.*\/image\/upload\//i.test(url)) return false;
      const tail = url.split("/image/upload/")[1]?.split("?")[0] || "";
      const parts = tail.split("/").filter(Boolean);
      return !parts.some((part) => !/^[a-z]{1,4}_[^/]+$/i.test(part) && !/^v\d+$/i.test(part));
    });
    const warnings = [];
    if (photoPages.length) {
      warnings.push('<p class="admin-warning">Google Photos share links are album/photo web pages, not image files, so browsers cannot display them. Download the photo and upload it to Cloudinary, or paste a direct image URL.</p>');
    }
    if (incompleteCloudinary.length) {
      warnings.push('<p class="admin-warning">This Cloudinary URL is incomplete (it is missing the asset/public-ID path), so it returns 404. Copy the full Delivery URL from Cloudinary Media Library.</p>');
    }
    return `
      <div class="admin-image-preview-grid">
        ${urls.slice(0, 20).map((url, index) => `
          <figure data-image-url="${escapeHtml(url)}">
            <img src="${escapeHtml(url)}" alt="" loading="lazy">
            <figcaption>${index === 0 ? "Cover" : `Image ${index + 1}`}</figcaption>
            <div class="admin-image-controls">
              ${index === 0
                ? '<span class="admin-image-cover">Cover</span>'
                : '<button type="button" data-admin-image-action="cover">Set cover</button>'}
              <button type="button" data-admin-image-action="remove" aria-label="Remove image">×</button>
            </div>
          </figure>
        `).join("")}
      </div>
      <p class="admin-hint">${urls.length} image${urls.length === 1 ? "" : "s"}. The first image is the cover. Use the buttons on a thumbnail to remove it or make it the cover before saving.</p>
      ${warnings.join("")}
    `;
  }

  function updateAdminImagePreview(container, raw) {
    if (container) container.innerHTML = adminImagePreviewHTML(raw);
  }

  function adminProductMatches(product) {
    const query = adminProductQuery.trim().toLowerCase();
    const made = product.madeToOrder === true;
    const stock = Number(product.stock);
    if (adminProductFilter === "made" && !made) return false;
    if (adminProductFilter === "low" && (made || !Number.isInteger(stock) || stock <= 0 || stock > 5)) return false;
    if (adminProductFilter === "sold-out" && (made || stock !== 0)) return false;
    if (!query) return true;
    return [product.name, product.id, product.category, product.subCategory]
      .some((value) => String(value || "").toLowerCase().includes(query));
  }

  function adminOrderMatches(order) {
    const query = adminOrderQuery.trim().toLowerCase();
    const address = order.shippingAddress || {};
    if (adminOrderStatus === "paid" && order.status !== "paid") return false;
    if (adminOrderStatus === "pending" && order.status !== "pending_payment") return false;
    if (adminOrderStatus === "failed" && !["failed", "payment_failed", "expired", "cancelled"].includes(order.status)) return false;
    if (!query) return true;
    const haystack = [
      order.id,
      order.email,
      order.status,
      order.fulfillmentStatus,
      order.trackingNumber,
      address.fullName,
      address.phone,
      address.address,
      address.city,
      address.pin,
      ...(order.items || []).map((item) => item.name),
    ].map((value) => String(value || "").toLowerCase());
    return haystack.some((value) => value.includes(query));
  }

  function adminPageSlice(items, page) {
    const totalPages = Math.max(1, Math.ceil(items.length / ADMIN_PAGE_SIZE));
    const currentPage = Math.min(Math.max(1, page), totalPages);
    const start = (currentPage - 1) * ADMIN_PAGE_SIZE;
    return {
      items: items.slice(start, start + ADMIN_PAGE_SIZE),
      page: currentPage,
      totalPages,
      start,
      total: items.length,
    };
  }

  function adminPaginationHTML(kind, pageData) {
    if (!pageData.total) return "";
    const from = pageData.start + 1;
    const to = Math.min(pageData.start + ADMIN_PAGE_SIZE, pageData.total);
    const buttons = [];
    if (pageData.totalPages > 1) {
      buttons.push(`<button class="admin-page-button" type="button" data-admin-page-kind="${kind}" data-admin-page="${pageData.page - 1}" ${pageData.page <= 1 ? "disabled" : ""}>Previous</button>`);
      buttons.push(`<span class="admin-page-status">Page ${pageData.page} of ${pageData.totalPages}</span>`);
      buttons.push(`<button class="admin-page-button" type="button" data-admin-page-kind="${kind}" data-admin-page="${pageData.page + 1}" ${pageData.page >= pageData.totalPages ? "disabled" : ""}>Next</button>`);
    }
    return `<div class="admin-pagination"><span class="admin-page-count">${from}–${to} of ${pageData.total}</span>${buttons.join("")}</div>`;
  }

  function adminKpiHTML(label, value, modifier = "") {
    return `<div class="admin-kpi${modifier ? ` admin-kpi--${modifier}` : ""}"><span class="admin-kpi-value">${value}</span><span class="admin-kpi-label">${label}</span></div>`;
  }

  function csvCell(value) {
    return `"${String(value == null ? "" : value).replace(/"/g, '""')}"`;
  }

  function exportAdminOrdersCsv() {
    const orders = adminOrders.filter(adminOrderMatches);
    const rows = [
      ["Order ID", "Date", "Payment", "Fulfilment", "Customer", "Phone", "Email", "Address", "City", "PIN", "Items", "Total INR", "Tracking"],
      ...orders.map((order) => {
        const address = order.shippingAddress || {};
        return [
          order.id,
          formatOrderDate(order.createdAt),
          orderStatusLabel(order.status || "pending_payment"),
          fulfillmentStatusLabel(order.fulfillmentStatus || "processing"),
          address.fullName,
          address.phone,
          order.email,
          address.address,
          address.city,
          address.pin,
          (order.items || []).map((item) => `${item.name} x ${item.quantity}`).join("; "),
          (Number(order.totalPaise) || 0) / 100,
          order.trackingNumber,
        ];
      }),
    ];
    const csv = rows.map((row) => row.map(csvCell).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `craftopia-orders-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function openAdminProductEdit(productId) {
    const product = adminProducts.find((entry) => entry.id === productId);
    if (!product || !adminProductEditForm || !adminProductEditModal) return;
    const form = adminProductEditForm;
    const made = product.madeToOrder === true;
    const images = adminProductImages(product);
    form.dataset.productId = product.id;
    form.elements.namedItem("name").value = String(product.name || "");
    form.elements.namedItem("category").value = String(product.category || "");
    form.elements.namedItem("subCategory").value = String(product.subCategory || "");
    form.elements.namedItem("price").value = Number(product.pricePaise || 0) / 100;
    form.elements.namedItem("description").value = String(product.description || "");
    form.elements.namedItem("images").value = images.join("\n");
    form.elements.namedItem("mode").value = made ? "made-to-order" : "fixed";
    const stock = form.elements.namedItem("stock");
    stock.disabled = made;
    stock.value = made ? "" : Number(product.stock) || 0;
    if (adminEditError) {
      adminEditError.hidden = true;
      adminEditError.textContent = "";
    }
    updateAdminImagePreview(adminEditImagePreview, images);
    setAdminUploadStatus(form, `${images.length} image${images.length === 1 ? "" : "s"} attached.`);
    adminProductEditModal.hidden = false;
    document.body.classList.add("admin-modal-open");
    form.elements.namedItem("name").focus();
  }

  function closeAdminProductEdit() {
    if (adminProductEditModal) adminProductEditModal.hidden = true;
    if (adminProductEditForm) adminProductEditForm.removeAttribute("data-product-id");
    if (adminEditError) {
      adminEditError.hidden = true;
      adminEditError.textContent = "";
    }
    document.body.classList.remove("admin-modal-open");
  }

  function adminProductsHTML() {
    const filtered = adminProducts.filter(adminProductMatches);
    const pageData = adminPageSlice(filtered, adminProductPage);
    adminProductPage = pageData.page;
    const madeCount = adminProducts.filter((product) => product.madeToOrder === true).length;
    const lowStock = adminProducts.filter((product) => {
      const stock = Number(product.stock);
      return product.madeToOrder !== true && Number.isInteger(stock) && stock > 0 && stock <= 5;
    }).length;
    const soldOut = adminProducts.filter((product) => product.madeToOrder !== true && Number(product.stock) === 0).length;

    const rows = pageData.items.length
      ? pageData.items.map((product) => {
          const made = product.madeToOrder === true;
          const images = adminProductImages(product);
          return `
            <article class="admin-product" data-product-id="${escapeHtml(String(product.id || ""))}">
              <div class="admin-product-copy">
                <h3>${escapeHtml(String(product.name || "Product"))}</h3>
                <p>${escapeHtml(String(product.category || ""))}${product.subCategory ? ` · ${escapeHtml(String(product.subCategory))}` : ""}</p>
                <p class="admin-product-meta">ID: ${escapeHtml(String(product.id || ""))} · ${images.length} image${images.length === 1 ? "" : "s"}</p>
              </div>
              <div class="admin-product-controls">
                <label>Price ₹<input data-admin-price type="number" min="1" step="1" value="${Number(product.pricePaise || 0) / 100}"></label>
                <label>Mode
                  <select data-admin-mode>
                    <option value="made-to-order"${made ? " selected" : ""}>Made to order</option>
                    <option value="fixed"${made ? "" : " selected"}>Fixed stock</option>
                  </select>
                </label>
                <label>Stock<input data-admin-stock type="number" min="0" step="1" value="${made ? "" : Number(product.stock) || 0}" ${made ? "disabled" : ""}></label>
                <div class="admin-product-actions">
                  <button class="account-small-button" type="button" data-admin-edit>Edit all</button>
                  <button class="account-small-button account-small-button--dark" type="button" data-admin-save>Save</button>
                  <button class="account-text-button" type="button" data-admin-delete>Delete</button>
                </div>
              </div>
              <details class="admin-product-images">
                <summary>Edit images (${images.length})</summary>
                <textarea data-admin-images rows="3" maxlength="12000" placeholder="One direct image URL per line">${images.map((image) => escapeHtml(image)).join("\n")}</textarea>
                <div class="admin-image-preview" data-admin-image-preview>${adminImagePreviewHTML(images)}</div>
                <div class="admin-form-actions">
                  <button class="account-small-button account-small-button--dark" type="button" data-admin-save-images>Save images</button>
                  <span class="admin-hint">First image is the cover. Drive share links are converted.</span>
                </div>
              </details>
            </article>
          `;
        }).join("")
      : `<p class="admin-status">${adminProducts.length ? "No products match this filter." : "No products yet. Add the first one above."}</p>`;

    return `
      <section class="admin-panel">
        <div class="admin-kpis">
          ${adminKpiHTML("Products", adminProducts.length)}
          ${adminKpiHTML("Made to order", madeCount)}
          ${adminKpiHTML("Low stock", lowStock, "warn")}
          ${adminKpiHTML("Sold out", soldOut, "danger")}
        </div>
        <div class="admin-panel-head">
          <div><p class="admin-eyebrow">Catalogue</p><h2>Add a product</h2></div>
        </div>
        <form class="admin-form" id="adminProductForm">
          <div class="admin-form-grid">
            <label class="admin-form-wide">Title<input name="name" required maxlength="200" placeholder="e.g. Birthday Magazine"></label>
            <label>Category<input name="category" value="Magazines" maxlength="80"></label>
            <label>Sub-category<input name="subCategory" maxlength="80" placeholder="e.g. Birthday Magazine"></label>
            <label>Price ₹<input name="price" type="number" min="1" step="1" required placeholder="449"></label>
            <label>Availability
              <select name="mode" id="adminProductMode">
                <option value="made-to-order">Made to order</option>
                <option value="fixed">Fixed stock quantity</option>
              </select>
            </label>
            <label class="admin-form-wide">Stock quantity<input name="stock" id="adminProductStock" type="number" min="0" step="1" value="0" disabled></label>
            <label class="admin-form-wide">Description<textarea name="description" rows="3" maxlength="4000"></textarea></label>
            <label class="admin-form-wide">Image URLs <span class="admin-hint">You can paste URLs or upload files below. Google Drive share links are converted automatically.</span><textarea id="adminProductImages" name="images" rows="3" placeholder="https://…/image.jpg"></textarea></label>
            <div class="admin-form-wide admin-image-upload-row">
              <label class="admin-upload-button">
                <input type="file" accept="image/*" multiple data-admin-upload>
                <span>Upload Images from Computer</span>
              </label>
              <span class="admin-upload-status" data-admin-upload-status>No images uploaded yet.</span>
            </div>
            <div class="admin-form-wide admin-image-preview" id="adminImagePreview">${adminImagePreviewHTML("")}</div>
          </div>
          <div class="admin-form-actions">
            <button class="button button--solid" type="submit">Add product</button>
          </div>
        </form>
      </section>
      <section class="admin-panel">
        <div class="admin-panel-head">
          <div><p class="admin-eyebrow">Live catalogue</p><h2>Products <span class="admin-count">${adminProducts.length}</span></h2></div>
          <button class="account-small-button" type="button" data-admin-reload>Refresh</button>
        </div>
        <div class="admin-toolbar">
          <input class="admin-search" data-admin-product-search type="search" placeholder="Search title, category or ID" value="${escapeHtml(adminProductQuery)}">
          <select class="admin-filter" data-admin-product-filter>
            <option value="all"${adminProductFilter === "all" ? " selected" : ""}>All availability</option>
            <option value="made"${adminProductFilter === "made" ? " selected" : ""}>Made to order</option>
            <option value="low"${adminProductFilter === "low" ? " selected" : ""}>Low stock (1–5)</option>
            <option value="sold-out"${adminProductFilter === "sold-out" ? " selected" : ""}>Sold out</option>
          </select>
          <button class="account-text-button" type="button" data-admin-product-clear>Clear filters</button>
        </div>
        <div class="admin-product-list">${rows}</div>
        ${adminPaginationHTML("products", pageData)}
      </section>
    `;
  }

  function adminOrdersHTML() {
    if (!adminOrders.length) {
      return '<div class="admin-panel"><p class="admin-status">No orders yet.</p><button class="account-small-button" type="button" data-admin-reload>Refresh</button></div>';
    }

    const filtered = adminOrders.filter(adminOrderMatches);
    const pageData = adminPageSlice(filtered, adminOrderPage);
    adminOrderPage = pageData.page;
    const paidCount = adminOrders.filter((order) => order.status === "paid").length;
    const pendingCount = adminOrders.filter((order) => order.status === "pending_payment").length;
    const shippedCount = adminOrders.filter((order) => order.fulfillmentStatus === "shipped").length;
    const deliveredCount = adminOrders.filter((order) => order.fulfillmentStatus === "delivered").length;

    const rows = pageData.items.length
      ? pageData.items.map((order) => {
          const address = order.shippingAddress || {};
          const items = Array.isArray(order.items) ? order.items : [];
          const fulfillment = order.fulfillmentStatus || "processing";
          const tracking = String(order.trackingNumber || "");
          const trackingLink = /^https?:\/\//i.test(tracking)
            ? `<a class="admin-tracking-link" href="${escapeHtml(tracking)}" target="_blank" rel="noopener noreferrer">Open tracking link</a>`
            : "";
          return `
            <article class="admin-order" data-order-id="${escapeHtml(String(order.id || ""))}">
              <header class="admin-order-head">
                <div>
                  <h3>#${escapeHtml(String(order.id || ""))}</h3>
                  <p>${escapeHtml(formatOrderDate(order.createdAt))} · ${escapeHtml(orderStatusLabel(order.status || "pending_payment"))}</p>
                </div>
                <strong>${formatPaise(Number(order.totalPaise) || 0)}</strong>
              </header>
              <div class="admin-order-grid">
                <div>
                  <p class="admin-order-label">Customer</p>
                  <p><strong>${escapeHtml(String(address.fullName || order.email || "Customer"))}</strong></p>
                  <p>${escapeHtml(String(address.phone || ""))}</p>
                  <p>${escapeHtml(String(order.email || ""))}</p>
                </div>
                <div>
                  <p class="admin-order-label">Ship to</p>
                  <p>${escapeHtml(String(address.address || ""))}</p>
                  <p>${escapeHtml(String(address.city || ""))} ${escapeHtml(String(address.pin || ""))}</p>
                </div>
                <div>
                  <p class="admin-order-label">Items</p>
                  ${items.map((item) => `<p>${escapeHtml(String(item.name || "Item"))} × ${Number(item.quantity) || 0}</p>`).join("")}
                </div>
                <div>
                  <p class="admin-order-label">Fulfilment</p>
                  <select data-admin-fulfillment>
                    <option value="processing"${fulfillment === "processing" ? " selected" : ""}>Processing / Crafting</option>
                    <option value="shipped"${fulfillment === "shipped" ? " selected" : ""}>Shipped</option>
                    <option value="delivered"${fulfillment === "delivered" ? " selected" : ""}>Delivered</option>
                  </select>
                  <input data-admin-tracking maxlength="80" placeholder="Tracking number or short URL" value="${escapeHtml(tracking)}">
                  ${trackingLink}
                  <button class="account-small-button account-small-button--dark" type="button" data-admin-order-save>Save fulfilment</button>
                  ${deliveryNoticeHTML("delivery-note--admin")}
                </div>
              </div>
            </article>
          `;
        }).join("")
      : '<p class="admin-status">No orders match this filter.</p>';

    return `
      <section class="admin-panel">
        <div class="admin-kpis">
          ${adminKpiHTML("Orders", adminOrders.length)}
          ${adminKpiHTML("Paid", paidCount, "good")}
          ${adminKpiHTML("Pending", pendingCount, "warn")}
          ${adminKpiHTML("Shipped", shippedCount)}
          ${adminKpiHTML("Delivered", deliveredCount, "good")}
        </div>
        <div class="admin-panel-head">
          <div><p class="admin-eyebrow">Fulfilment</p><h2>Orders <span class="admin-count">${adminOrders.length}</span></h2></div>
          <div class="admin-head-actions">
            <button class="account-small-button" type="button" data-admin-orders-export>Export CSV</button>
            <button class="account-small-button" type="button" data-admin-reload>Refresh</button>
          </div>
        </div>
        <div class="admin-toolbar">
          <input class="admin-search" data-admin-order-search type="search" placeholder="Search order, customer, phone, tracking" value="${escapeHtml(adminOrderQuery)}">
          <select class="admin-filter" data-admin-order-status-filter>
            <option value="all"${adminOrderStatus === "all" ? " selected" : ""}>All payments</option>
            <option value="paid"${adminOrderStatus === "paid" ? " selected" : ""}>Paid</option>
            <option value="pending"${adminOrderStatus === "pending" ? " selected" : ""}>Payment pending</option>
            <option value="failed"${adminOrderStatus === "failed" ? " selected" : ""}>Failed / expired</option>
          </select>
        </div>
        <div class="admin-order-list">${rows}</div>
        ${adminPaginationHTML("orders", pageData)}
      </section>
    `;
  }

  // ---------- checkout ----------

  function showWorkerBanner() {
    if (!IS_LOCAL_PREVIEW) return;
    if (!workerBanner || workerBannerDismissed) return;
    workerBanner.hidden = false;
  }

  function hideWorkerBanner() {
    workerAvailable = true;
    if (workerBanner) workerBanner.hidden = true;
  }

  async function checkWorkerHealth() {
    if (!API_CONFIGURED) {
      workerAvailable = false;
      showWorkerBanner();
      return false;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    try {
      const response = await fetch(`${API_ROOT}/health`, {
        signal: controller.signal,
        cache: "no-store",
      });
      workerAvailable = response.ok;
      if (response.ok) {
        const data = await response.json().catch(() => null);
        if (data) {
          if (Number.isInteger(data.shippingPaise)) {
            storeSettings.shippingPaise = data.shippingPaise;
          }
        }
      }
    } catch {
      workerAvailable = false;
    } finally {
      clearTimeout(timer);
    }

    if (workerAvailable) hideWorkerBanner();
    else showWorkerBanner();

    if (!cartPage.hidden) renderCart();
    renderCartDrawer();
    if (!checkoutPage.hidden) renderCheckout();
    if (!accountPage.hidden && accountTab === "orders") renderAccountContent();
    return workerAvailable;
  }

  async function apiFetch(path, options = {}) {
    if (!API_CONFIGURED) {
      throw new Error("The checkout backend isn't configured yet.");
    }
    if (!currentUser) {
      throw new Error("Sign in to continue.");
    }

    let token;
    try {
      token = await currentUser.getIdToken();
    } catch {
      throw new Error("Your session expired. Please sign in again.");
    }

    let appCheckToken = "";
    if (appCheck) {
      try {
        appCheckToken = (await getAppCheckToken(appCheck, false)).token;
      } catch {
        throw new Error("Could not verify this browser. Reload the page and try again.");
      }
    }

    let response;
    try {
      response = await fetch(`${API_ROOT}${path}`, {
        ...options,
        headers: {
          ...(options.body ? { "Content-Type": "application/json" } : {}),
          ...(options.headers || {}),
          Authorization: `Bearer ${token}`,
          ...(appCheckToken ? { "X-Firebase-AppCheck": appCheckToken } : {}),
        },
      });
    } catch {
      workerAvailable = false;
      showWorkerBanner();
      throw new Error("Can't reach the checkout service. Is the Worker running?");
    }

    workerAvailable = true;
    hideWorkerBanner();

    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    if (!response.ok) {
      const error = new Error(data?.error?.message || `Request failed (${response.status}).`);
      error.status = response.status;
      error.code = data?.error?.code;
      throw error;
    }

    return data;
  }

  function getCheckoutDraft() {
    if (!checkoutDraft) {
      const saved = addresses[0] || {};
      checkoutDraft = {
        fullName: saved.fullName || "",
        phone: saved.phone || "",
        address: saved.address || "",
        city: saved.city || "",
        pin: saved.pin || "",
        note: cartNote || "",
      };
    }
    return checkoutDraft;
  }

  function checkoutCartLines() {
    return cart
      .map((entry) => {
        const product = PRODUCTS.find((item) => item.id === entry.id);
        if (!product) return null;
        return { ...entry, product, lineTotal: product.price * entry.quantity };
      })
      .filter(Boolean);
  }

  function renderCheckout() {
    if (!authReady) {
      checkoutContent.innerHTML = `
        <div class="checkout-card checkout-gate">
          <div class="auth-loading" role="status">
            <span class="auth-spinner" aria-hidden="true"></span>
            Checking sign-in…
          </div>
        </div>
      `;
      return;
    }

    if (!currentUser) {
      checkoutContent.innerHTML = `
        <div class="checkout-card checkout-gate">
          <h2 class="checkout-gate-title">Sign in to check out</h2>
          <p class="checkout-gate-copy">Your cart and saved addresses will be waiting.</p>
          <button class="google-button checkout-google" type="button" id="checkoutSignIn">
            ${GOOGLE_ICON}
            <span>Continue with Google</span>
          </button>
          <a class="continue-link" href="#cart">Back to cart</a>
        </div>
      `;
      return;
    }

    if (checkoutSuccess) {
      checkoutContent.innerHTML = `
        <div class="checkout-card checkout-success">
          <p class="checkout-kicker">Payment confirmed</p>
          <h2 class="checkout-success-title">Thank you</h2>
          <p class="checkout-success-copy">
            Order <strong>#${escapeHtml(String(checkoutSuccess.orderId).slice(0, 8))}</strong>
            ${Number.isFinite(checkoutSuccess.totalPaise) ? ` · ${formatPrice(checkoutSuccess.totalPaise / 100)}` : ""}
          </p>
          <p class="checkout-success-copy">
            We’ll email you from Razorpay, and your order will appear in the Orders tab.
          </p>
          <div class="checkout-success-actions">
            <a class="button button--solid" href="#account">View orders</a>
            <a class="button button--outline" href="#browse">Continue shopping</a>
          </div>
        </div>
      `;
      return;
    }

    if (!cart.length) {
      checkoutContent.innerHTML = `
        <div class="checkout-card checkout-gate">
          <h2 class="checkout-gate-title">Your cart is empty</h2>
          <p class="checkout-gate-copy">Add a piece before checking out.</p>
          <a class="button button--solid" href="#browse">Shop now</a>
        </div>
      `;
      return;
    }

    const draft = getCheckoutDraft();
    const lines = checkoutCartLines();
    const clientTotal = lines.reduce((sum, line) => sum + line.lineTotal, 0);
    const clientSubtotalPaise = Math.round(clientTotal * 100);
    const clientShippingPaise = Number.isInteger(storeSettings.shippingPaise)
      ? storeSettings.shippingPaise
      : 12000;
    const clientTotalPaise = clientSubtotalPaise + clientShippingPaise;
    const backendNote = !API_CONFIGURED
      ? '<p class="checkout-error" role="alert">The checkout backend is not configured yet. Set API_BASE_URL in js/api-config.js.</p>'
      : workerAvailable === false
        ? IS_LOCAL_PREVIEW
          ? '<div class="checkout-preview-note" role="status"><strong>Local preview — checkout is offline.</strong> Start the Worker with <code>cd worker &amp;&amp; npm install &amp;&amp; npm run dev</code>, then press <strong>Retry</strong> in the banner above.</div>'
          : '<div class="checkout-preview-note checkout-preview-note--production" role="status"><span><strong>Checkout is temporarily unavailable.</strong> We couldn’t reach the payment service. Please try again in a moment.</span><button class="checkout-retry" type="button" data-action="retry-worker">Try again</button></div>'
        : "";

    checkoutContent.innerHTML = `
      <div class="checkout-layout">
        <form class="checkout-card checkout-form" id="checkoutForm">
          <p class="checkout-kicker">Contact</p>
          <p class="checkout-email">${escapeHtml(currentUser.email || "Google account")}</p>

          <h2 class="checkout-subtitle">Shipping details</h2>
          <div class="checkout-fields">
            <label class="checkout-field checkout-field--wide">
              Full name
              <input name="fullName" required autocomplete="name" maxlength="80" value="${escapeHtml(draft.fullName)}">
            </label>
            <label class="checkout-field">
              Phone
              <input name="phone" required autocomplete="tel" maxlength="20" value="${escapeHtml(draft.phone)}">
            </label>
            <label class="checkout-field checkout-field--wide">
              Address
              <input name="address" required autocomplete="street-address" maxlength="200" value="${escapeHtml(draft.address)}">
            </label>
            <label class="checkout-field">
              City
              <input name="city" required autocomplete="address-level2" maxlength="80" value="${escapeHtml(draft.city)}">
            </label>
            <label class="checkout-field">
              PIN code
              <input name="pin" required inputmode="numeric" autocomplete="postal-code" maxlength="10" value="${escapeHtml(draft.pin)}">
            </label>
            <label class="checkout-field checkout-field--wide">
              Order note
              <textarea name="note" rows="3" maxlength="500">${escapeHtml(draft.note)}</textarea>
            </label>
          </div>

          ${checkoutError ? `<p class="checkout-error" role="alert">${escapeHtml(checkoutError)}</p>` : ""}
          ${backendNote}

          <button class="button button--solid checkout-pay" type="submit" ${checkoutBusy || !API_CONFIGURED || workerAvailable === false ? "disabled" : ""}>
            ${checkoutBusy ? "Processing…" : `Pay ${formatPaise(clientTotalPaise)}`}
          </button>
          <p class="checkout-legal">
            Payments are processed securely by Razorpay. Craftopia never stores card details.
          </p>
        </form>

        <aside class="checkout-card checkout-summary">
          <h2 class="checkout-subtitle">Order summary</h2>
          <div class="checkout-lines">
            ${lines
              .map(
                (line) => `
                  <div class="checkout-line">
                    <span>${escapeHtml(line.product.name)} × ${line.quantity}</span>
                    <span>${formatPrice(line.lineTotal)}</span>
                  </div>
                `
              )
              .join("")}
          </div>
          <div class="checkout-total-row">
            <span>Subtotal</span>
            <span>${formatPaise(clientSubtotalPaise)}</span>
          </div>
          <div class="checkout-total-row">
            <span>Shipping <em>flat</em></span>
            <span>${formatPaise(clientShippingPaise)}</span>
          </div>
          <div class="checkout-total-row checkout-total-row--grand">
            <span>Total</span>
            <span>${formatPaise(clientTotalPaise)}</span>
          </div>
          <p class="checkout-delivery">${DELIVERY_NOTICE}</p>
          <p class="checkout-legal">
            Final prices and totals are recalculated on the server before payment.
          </p>
        </aside>
      </div>
    `;
  }

  function loadRazorpayScript() {
    if (window.Razorpay) return Promise.resolve();
    if (loadRazorpayScript.promise) return loadRazorpayScript.promise;

    loadRazorpayScript.promise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://checkout.razorpay.com/v1/checkout.js";
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => {
        loadRazorpayScript.promise = null;
        reject(new Error("Could not load Razorpay Checkout."));
      };
      document.head.appendChild(script);
    });

    return loadRazorpayScript.promise;
  }

  async function startCheckout(draft) {
    if (checkoutBusy) return;
    if (!currentUser) {
      checkoutError = "Sign in to continue.";
      renderCheckout();
      return;
    }

    checkoutBusy = true;
    checkoutError = "";
    renderCheckout();

    try {
      const data = await apiFetch("/checkout/create", {
        method: "POST",
        body: JSON.stringify({
          items: cart.map(({ id, quantity }) => ({ id, quantity })),
          address: {
            fullName: draft.fullName,
            phone: draft.phone,
            address: draft.address,
            city: draft.city,
            pin: draft.pin,
          },
          note: draft.note,
        }),
      });

      checkoutAmountPaise = Number(data.amountPaise) || 0;
      await openRazorpayCheckout(data, draft);
    } catch (error) {
      checkoutBusy = false;
      const message = error?.message || "Couldn't start checkout.";
      const code = error?.code ? ` (${error.code})` : "";
      const status = error?.status ? ` · HTTP ${error.status}` : "";
      checkoutError = `${message}${code}${status}`;
      renderCheckout();
    }
  }

  async function openRazorpayCheckout(data, draft) {
    await loadRazorpayScript();
    if (!window.Razorpay) throw new Error("Could not load Razorpay Checkout.");

    let settled = false;
    const checkout = new window.Razorpay({
      key: data.keyId,
      amount: data.amountPaise,
      currency: data.currency,
      name: "Craftopia",
      description: `Order ${String(data.orderId).slice(0, 8)}`,
      order_id: data.razorpayOrderId,
      prefill: {
        name: draft.fullName,
        email: currentUser?.email || "",
        contact: draft.phone,
      },
      notes: { orderId: data.orderId },
      theme: { color: "#0b2a72" },
      handler: (response) => {
        settled = true;
        verifyCheckoutPayment(data.orderId, response);
      },
      modal: {
        ondismiss: () => {
          if (settled) return;
          checkoutBusy = false;
          checkoutError = "Payment was not completed. Your cart is still saved — press Pay to try again.";
          renderCheckout();
        },
      },
    });

    checkout.on("payment.failed", (response) => {
      settled = true;
      checkoutBusy = false;
      checkoutError = `${response?.error?.description || "Payment failed."} Press Pay to try again.`;
      renderCheckout();
    });

    checkout.open();
  }

  async function verifyCheckoutPayment(orderId, response) {
    checkoutBusy = true;
    checkoutError = "";
    renderCheckout();

    try {
      const result = await apiFetch("/checkout/verify", {
        method: "POST",
        body: JSON.stringify({
          orderId,
          razorpayOrderId: response.razorpay_order_id,
          razorpayPaymentId: response.razorpay_payment_id,
          razorpaySignature: response.razorpay_signature,
        }),
      });

      if (result.status === "paid") {
        finishCheckout(orderId);
        return;
      }
      if (result.status === "failed") {
        checkoutBusy = false;
        checkoutError = "Payment failed. No payment was captured. Press Pay to try again.";
        renderCheckout();
        return;
      }
    } catch (error) {
      // The webhook may still confirm the payment. Poll before showing an error.
      checkoutError = error.message || "";
    }

    await pollCheckoutOrder(orderId);
  }

  async function pollCheckoutOrder(orderId) {
    for (let attempt = 0; attempt < 15; attempt += 1) {
      if (checkoutPage.hidden) return;

      try {
        const data = await apiFetch(`/orders/${encodeURIComponent(orderId)}`);
        if (data?.order?.status === "paid") {
          finishCheckout(orderId, data.order.totalPaise);
          return;
        }
        if (data?.order?.status === "failed" || data?.order?.status === "payment_failed") {
          checkoutBusy = false;
          checkoutError = "Payment failed. No payment was captured. Press Pay to try again.";
          renderCheckout();
          return;
        }
        if (data?.order?.status === "expired") {
          checkoutBusy = false;
          checkoutError = "The stock hold for this order expired. Please place the order again.";
          renderCheckout();
          return;
        }
      } catch {
        // Keep polling while the webhook settles.
      }

      await new Promise((resolve) => setTimeout(resolve, 2000));
    }

    if (checkoutPage.hidden) return;

    // The webhook may have cleared the Firestore cart while we were polling.
    if (currentUser) await syncCartForUser(currentUser);

    checkoutBusy = false;
    checkoutError = "Payment is still being confirmed. Check the Orders tab in a moment — if money was deducted, the webhook will reconcile it.";
    renderCheckout();
  }

  function finishCheckout(orderId, totalPaise = checkoutAmountPaise) {
    closeCartDrawer({ restoreFocus: false });
    cart = [];
    cartNote = "";
    checkoutDraft = null;
    checkoutBusy = false;
    checkoutError = "";
    checkoutSuccess = {
      orderId,
      totalPaise: Number(totalPaise) || checkoutAmountPaise,
    };
    accountOrders = [];

    try {
      localStorage.removeItem(CART_KEY);
      localStorage.removeItem(CART_NOTE_KEY);
    } catch {
      // Ignore storage failures.
    }

    updateCartBadge();
    goToHash("#account");
  }

  function viewFromHash() {
    return location.hash === "#all-products" ? "all-products" : "browse";
  }

  // ---------- dropdowns ----------

  function dropdownNamed(name) {
    return dropdowns.find((dropdown) => dropdown.dataset.dropdown === name);
  }

  function setDropdownSelection(name, value) {
    const dropdown = dropdownNamed(name);
    if (!dropdown) return;

    const options = Array.from(dropdown.querySelectorAll(".dropdown-option"));
    const selected = options.find((option) => option.dataset.value === value);
    if (!selected) return;

    dropdown.querySelector(".dropdown-value").textContent = selected.textContent.trim();
    options.forEach((option) => option.classList.toggle("is-selected", option === selected));
  }

  function closeDropdowns() {
    dropdowns.forEach((dropdown) => {
      dropdown.classList.remove("is-open");
      dropdown.querySelector(".dropdown-trigger").setAttribute("aria-expanded", "false");
    });
  }

  function setActiveNav(view) {
    navLinks.forEach((link) => {
      const isActive = link.dataset.view === view;
      link.classList.toggle("is-active", isActive);
      if (isActive) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
  }

  function clearCategory() {
    state.category = null;
    state.subCategory = null;
    syncCategoryButtons();
  }

  function openNavMenu() {
    navDropdown.classList.add("is-open");
    allProductsLink.setAttribute("aria-expanded", "true");
    if (navScrim) navScrim.hidden = false;
    document.body.classList.add("nav-open");
  }

  function closeNavMenu() {
    navDropdown.classList.remove("is-open");
    allProductsLink.setAttribute("aria-expanded", "false");
    if (navScrim) navScrim.hidden = true;
    document.body.classList.remove("nav-open");
  }

  function applyView(view) {
    if (!VIEWS[view]) view = "browse";
    showCollection();
    state.view = view;
    clearCategory();

    // Each view starts at its own default order.
    state.sort = VIEWS[view].defaultSort;
    setDropdownSelection("sort", state.sort);

    setActiveNav(view);

    const hash = view === "all-products" ? "#all-products" : "#browse";
    if (location.search) {
      history.replaceState(null, "", `${location.pathname}${hash}`);
    }
    lastListingUrl = hash;
    render();
  }

  function goToHash(hash) {
    const target = `${location.pathname}${hash}`;
    const current = `${location.pathname}${location.search}${location.hash}`;
    if (current !== target) {
      history.pushState(null, "", target);
    }
    handleRoute();
  }

  function selectCategory(label) {
    if (label === MAGAZINE_CATEGORY) {
      history.pushState(null, "", `?category=${MAGAZINE_SLUG}`);
      openCategoryView(MAGAZINE_CATEGORY, null);
      return;
    }

    history.pushState(null, "", `?category=${encodeURIComponent(categorySlug(label))}`);
    openCategoryView(label, null);
  }

  function selectMagazineSub(slug) {
    const href = slug
      ? `?category=${MAGAZINE_SLUG}&sub=${encodeURIComponent(slug)}`
      : `?category=${MAGAZINE_SLUG}`;
    history.pushState(null, "", href);
    openCategoryView(MAGAZINE_CATEGORY, slug || null);
  }

  // ---------- events ----------

  dropdowns.forEach((dropdown) => {
    const name = dropdown.dataset.dropdown;
    const trigger = dropdown.querySelector(".dropdown-trigger");
    const options = Array.from(dropdown.querySelectorAll(".dropdown-option"));

    trigger.addEventListener("click", () => {
      const willOpen = !dropdown.classList.contains("is-open");
      closeDropdowns();

      if (willOpen) {
        dropdown.classList.add("is-open");
        trigger.setAttribute("aria-expanded", "true");
      }
    });

    options.forEach((option) => {
      option.addEventListener("click", () => {
        const value = option.dataset.value;

        if (name === "availability") state.availability = value;
        if (name === "price") state.price = value;
        if (name === "sort") state.sort = value;

        setDropdownSelection(name, value);
        closeDropdowns();
        trigger.focus();
        render();
      });
    });
  });

  allProductsLink.addEventListener("click", (event) => {
    event.preventDefault();

    const wasOpen = navDropdown.classList.contains("is-open");
    closeNavMenu();
    if (!wasOpen) openNavMenu();

    if (location.hash !== "#all-products" || location.search) {
      history.pushState(null, "", `${location.pathname}#all-products`);
    }
    applyView("all-products");
  });

  if (categoryMenu) {
    categoryMenu.addEventListener("click", (event) => {
      const button = event.target.closest("[data-category]");
      if (!button) return;
      const sub = button.dataset.subSlug;
      if (sub) selectMagazineSub(sub);
      else selectCategory(button.dataset.category);
      closeNavMenu();
      closeDropdowns();
      allProductsLink.focus();
    });
  }

  if (subcategoryBar) {
    subcategoryBar.addEventListener("click", (event) => {
      const chip = event.target.closest("[data-sub-slug]");
      if (!chip) return;
      selectMagazineSub(chip.dataset.subSlug || null);
    });
  }

  if (searchToggle) {
    searchToggle.addEventListener("click", () => {
      if (searchOverlay && !searchOverlay.hidden) closeSearch();
      else openSearch();
    });
  }

  if (searchClose) {
    searchClose.addEventListener("click", (event) => {
      closeSearch({ restoreFocus: event.detail === 0 });
    });
  }

  if (searchOverlay) {
    searchOverlay.addEventListener("click", (event) => {
      if (event.target.closest("[data-search-close]")) closeSearch();
      if (event.target.closest("[data-search-result]")) closeSearch({ restoreFocus: false });
    });
  }

  if (searchInput) {
    searchInput.addEventListener("input", () => renderSearchResults(searchInput.value));
    searchInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        const first = searchResults && searchResults.querySelector("a");
        if (first) {
          event.preventDefault();
          first.click();
        }
      }
      if (event.key === "ArrowDown") {
        const first = searchResults && searchResults.querySelector("a");
        if (first) {
          event.preventDefault();
          first.focus();
        }
      }
    });
  }

  if (bagLink) {
    bagLink.addEventListener("click", (event) => {
      event.preventDefault();
      openCartDrawer();
    });
  }

  if (cartDrawerClose) cartDrawerClose.addEventListener("click", () => closeCartDrawer());
  if (cartDrawerBackdrop) cartDrawerBackdrop.addEventListener("click", () => closeCartDrawer());

  if (cartDrawer) {
    cartDrawer.addEventListener("click", (event) => {
      const qty = event.target.closest("[data-cart-qty]");
      if (qty) {
        updateCartQuantity(qty.dataset.id, Number(qty.dataset.cartQty));
        return;
      }

      const remove = event.target.closest("[data-remove]");
      if (remove) {
        removeFromCart(remove.dataset.remove);
        return;
      }

      if (event.target.closest('[data-drawer-action="checkout"]')) {
        proceedToCheckout();
        return;
      }

      if (event.target.closest(".cart-drawer-view")) {
        closeCartDrawer({ restoreFocus: false });
        return;
      }

      if (event.target.closest("[data-close-drawer]")) closeCartDrawer();
    });
  }

  if (workerRetry) workerRetry.addEventListener("click", () => checkWorkerHealth());
  if (workerDismiss) {
    workerDismiss.addEventListener("click", () => {
      workerBannerDismissed = true;
      if (workerBanner) workerBanner.hidden = true;
    });
  }

  document.addEventListener("click", (event) => {
    const trigger = event.target.closest("[data-policy]");
    if (!trigger) return;
    event.preventDefault();
    lastPolicyTrigger = trigger;
    openPolicy(trigger.dataset.policy);
  });

  if (policyClose) policyClose.addEventListener("click", () => closePolicy());
  if (policyModal) {
    policyModal.addEventListener("click", (event) => {
      if (event.target.closest("[data-policy-close]")) closePolicy();
    });
  }

  // All internal links go through the SPA router so the query string
  // (?product=…, ?category=magazines…) and hash routes stay in sync.
  document.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }

    const link = event.target.closest("a[href]");
    if (!link || link.target === "_blank" || link.hasAttribute("download")) return;

    const href = link.getAttribute("href");
    if (!href) return;

    if (href.startsWith("?")) {
      event.preventDefault();
      history.pushState(null, "", href);
      handleRoute();
      return;
    }

    if (href.startsWith("#")) {
      event.preventDefault();
      goToHash(href);
    }
  });

  productDetail.addEventListener("click", (event) => {
    const galleryThumb = event.target.closest("[data-gallery-index]");
    if (galleryThumb) {
      setGalleryIndex(Number(galleryThumb.dataset.galleryIndex));
      return;
    }

    if (event.target.closest("[data-gallery-prev]")) {
      setGalleryIndex(galleryIndex - 1);
      return;
    }

    if (event.target.closest("[data-gallery-next]")) {
      setGalleryIndex(galleryIndex + 1);
      return;
    }

    const qtyButton = event.target.closest("[data-qty]");

    if (qtyButton) {
      state.quantity = Math.min(99, Math.max(1, state.quantity + Number(qtyButton.dataset.qty)));
      updateQuantity();
      return;
    }

    if (event.target.closest('[data-action="add-to-cart"]') && currentProduct) {
      addToCart(currentProduct.id, state.quantity);
      openCartDrawer();
      return;
    }

    if (event.target.closest('[data-action="buy-now"]') && currentProduct) {
      addToCart(currentProduct.id, state.quantity);
      proceedToCheckout();
      return;
    }

    if (event.target.closest('[data-action="share"]')) shareProduct();
  });

  productDetail.addEventListener("keydown", (event) => {
    if (!event.target.closest(".product-gallery")) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    setGalleryIndex(galleryIndex + (event.key === "ArrowRight" ? 1 : -1));
  });

  cartContent.addEventListener("click", (event) => {
    const qtyButton = event.target.closest("[data-cart-qty]");

    if (qtyButton) {
      updateCartQuantity(qtyButton.dataset.id, Number(qtyButton.dataset.cartQty));
      return;
    }

    const removeButton = event.target.closest("[data-remove]");

    if (removeButton) {
      removeFromCart(removeButton.dataset.remove);
      return;
    }

    if (event.target.closest('[data-action="checkout"]')) {
      proceedToCheckout();
      return;
    }
  });

  cartContent.addEventListener("input", (event) => {
    if (event.target.id !== "orderInstructions") return;

    cartNote = event.target.value;
    saveCartNote();
  });

  cartContent.addEventListener("focusout", (event) => {
    if (event.target.id !== "orderInstructions" || !currentUser) return;

    clearTimeout(cartWriteTimer);
    writeUserCart();
  });

  authPanel.addEventListener("click", (event) => {
    if (event.target.closest("#googleSignIn")) {
      handleGoogleSignIn();
      return;
    }

    if (event.target.closest("#signOutButton")) handleSignOut();
  });

  authPanel.addEventListener("change", (event) => {
    if (event.target.id !== "authNewsletter") return;

    newsletterChecked = event.target.checked;
    saveNewsletterPreference();
  });

  accountPage.addEventListener("click", (event) => {
    const invoiceButton = event.target.closest('[data-action="view-invoice"]');
    if (invoiceButton) {
      openInvoice(invoiceButton.dataset.orderId);
      return;
    }

    if (event.target.closest("#deleteAccountButton")) {
      deleteAccount();
      return;
    }

    if (event.target.closest("#adminLink")) {
      goToHash("#admin");
      return;
    }

    if (event.target.closest('[data-action="dismiss-checkout-success"]')) {
      checkoutSuccess = null;
      renderAccountContent();
      return;
    }

    const tabButton = event.target.closest("[data-account-tab]");

    if (tabButton) {
      selectAccountTab(tabButton.dataset.accountTab);
      return;
    }

    if (event.target.closest("#accountProfileButton")) {
      selectAccountTab("profile");
      return;
    }

    if (event.target.closest("#editContactButton")) {
      const note = document.getElementById("contactNote");
      if (note) note.hidden = false;
      return;
    }

    if (event.target.closest("#addAddressButton")) {
      addressFormOpen = true;
      renderAccountContent();
      const firstInput = accountContent.querySelector('#addressForm input[name="fullName"]');
      if (firstInput) firstInput.focus();
      return;
    }

    if (event.target.closest("#cancelAddressButton")) {
      addressFormOpen = false;
      renderAccountContent();
      return;
    }

    const removeButton = event.target.closest("[data-remove-address]");

    if (removeButton) {
      removeAddress(removeButton.dataset.removeAddress);
      return;
    }

    if (event.target.closest("#signOutButton")) {
      handleSignOut();
      return;
    }

    if (event.target.closest("#signOutAllButton")) {
      const notice = document.getElementById("accountNotice");
      if (notice) {
        notice.textContent =
          "Signing out of every device requires a server-side admin action. Use Sign out to end this browser session.";
        notice.hidden = false;
      }
    }
  });

  accountPage.addEventListener("submit", (event) => {
    if (event.target.id !== "addressForm") return;

    event.preventDefault();
    saveAddressFromForm(event.target);
  });


  if (invoiceModal) {
    invoiceModal.addEventListener("click", (event) => {
      if (event.target.closest("[data-invoice-close]") || event.target === invoiceModal) {
        closeInvoice();
      }
    });
  }
  if (invoiceClose) invoiceClose.addEventListener("click", closeInvoice);
  if (invoicePrint) {
    invoicePrint.addEventListener("click", () => {
      if (invoiceOrder) window.print();
    });
  }
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && invoiceModal && !invoiceModal.hidden) {
      closeInvoice();
    }
  });

  document.addEventListener("error", (event) => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement)) return;
    const host = image.closest(
      ".product-media, .product-detail-media, .product-gallery-thumb, .admin-image-preview-grid figure, .cart-drawer-thumb, .cart-item-media, .account-collage-tile"
    );
    if (!host) return;
    image.style.display = "none";
    host.classList.add("image-missing");
  }, true);

  document.addEventListener("change", (event) => {
    const input = event.target.closest("[data-admin-upload]");
    if (!input) return;
    handleAdminImageUploads(input);
  });

  document.addEventListener("click", (event) => {
    const actionButton = event.target.closest("[data-admin-image-action]");
    if (!actionButton) return;
    event.preventDefault();
    const figure = actionButton.closest("figure[data-image-url]");
    const url = figure?.dataset.imageUrl;
    if (!figure || !url) return;

    const form = figure.closest("form");
    const row = figure.closest("[data-product-id]");
    const textarea = form
      ? form.querySelector('textarea[name="images"]')
      : row?.querySelector("[data-admin-images]");
    const preview = form
      ? form.querySelector(".admin-image-preview")
      : row?.querySelector("[data-admin-image-preview]");
    if (!textarea) return;

    let images = normaliseAdminImageUrls(textarea.value);
    if (actionButton.dataset.adminImageAction === "remove") {
      images = images.filter((image) => image !== url);
    } else if (actionButton.dataset.adminImageAction === "cover") {
      images = [url, ...images.filter((image) => image !== url)];
    }
    textarea.value = images.join("\n");
    updateAdminImagePreview(preview, images);
    if (form) {
      setAdminUploadStatus(
        form,
        `${images.length} image${images.length === 1 ? "" : "s"} attached. Save to apply.`
      );
    }
  });

  if (adminProductEditModal) {
    adminProductEditModal.addEventListener("click", (event) => {
      if (event.target.closest("[data-admin-edit-close]") || event.target === adminProductEditModal) {
        closeAdminProductEdit();
      }
    });
  }
  if (adminEditClose) adminEditClose.addEventListener("click", closeAdminProductEdit);
  if (adminProductEditForm) {
    adminProductEditForm.addEventListener("input", (event) => {
      if (event.target.name === "images") {
        updateAdminImagePreview(adminEditImagePreview, event.target.value);
      }
    });
    adminProductEditForm.addEventListener("change", (event) => {
      if (event.target.id !== "adminEditMode") return;
      const stock = adminProductEditForm.elements.namedItem("stock");
      if (!stock) return;
      const made = event.target.value === "made-to-order";
      stock.disabled = made;
      if (made) stock.value = "";
    });
    adminProductEditForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = event.target;
      const productId = form.dataset.productId;
      if (!productId) return;
      const data = new FormData(form);
      const madeToOrder = data.get("mode") === "made-to-order";
      const body = {
        name: String(data.get("name") || "").trim(),
        category: String(data.get("category") || "").trim(),
        subCategory: String(data.get("subCategory") || "").trim(),
        price: Number(data.get("price")),
        description: String(data.get("description") || "").trim(),
        images: normaliseAdminImageUrls(data.get("images")),
        madeToOrder,
      };
      if (!body.name) {
        if (adminEditError) {
          adminEditError.textContent = "Enter a product title.";
          adminEditError.hidden = false;
        }
        return;
      }
      if (!madeToOrder) body.stock = Number(data.get("stock") || 0);
      if (adminEditError) adminEditError.hidden = true;
      try {
        await apiFetch(`/admin/products/${encodeURIComponent(productId)}`, {
          method: "PATCH",
          body: JSON.stringify(body),
        });
        closeAdminProductEdit();
        adminNotice = "Product updated. Changes are live.";
        await loadAdminData();
      } catch (error) {
        if (adminEditError) {
          adminEditError.textContent = error.message || "Couldn't update the product.";
          adminEditError.hidden = false;
        }
      }
    });
  }

  async function adminMutate(action, message) {
    try {
      await action();
      adminNotice = message;
      await loadAdminData();
    } catch (error) {
      adminLoading = false;
      adminError = error.message || "The admin action failed.";
      renderAdmin();
    }
  }

  if (adminPage) {
    adminPage.addEventListener("click", async (event) => {
      const tab = event.target.closest("[data-admin-tab]");
      if (tab) {
        adminTab = tab.dataset.adminTab === "orders" ? "orders" : "products";
        adminNotice = "";
        renderAdmin();
        return;
      }

      if (event.target.closest("[data-admin-reload]")) {
        await loadAdminData();
        return;
      }

      const pageButton = event.target.closest("[data-admin-page]");
      if (pageButton) {
        const page = Number(pageButton.dataset.adminPage) || 1;
        if (pageButton.dataset.adminPageKind === "orders") adminOrderPage = page;
        else adminProductPage = page;
        renderAdmin();
        return;
      }

      if (event.target.closest("[data-admin-orders-export]")) {
        exportAdminOrdersCsv();
        return;
      }

      if (event.target.closest("[data-admin-product-clear]")) {
        adminProductQuery = "";
        adminProductFilter = "all";
        adminProductPage = 1;
        renderAdmin();
        return;
      }

      const editButton = event.target.closest("[data-admin-edit]");
      if (editButton) {
        const row = editButton.closest("[data-product-id]");
        if (row?.dataset.productId) openAdminProductEdit(row.dataset.productId);
        return;
      }

      const saveImagesButton = event.target.closest("[data-admin-save-images]");
      if (saveImagesButton) {
        const row = saveImagesButton.closest("[data-product-id]");
        const id = row?.dataset.productId;
        const textarea = row?.querySelector("[data-admin-images]");
        if (!id || !textarea) return;
        const images = normaliseAdminImageUrls(textarea.value);
        await adminMutate(
          () => apiFetch(`/admin/products/${encodeURIComponent(id)}`, {
            method: "PATCH",
            body: JSON.stringify({ images }),
          }),
          "Product images updated."
        );
        return;
      }

      const deleteButton = event.target.closest("[data-admin-delete]");
      if (deleteButton) {
        const row = deleteButton.closest("[data-product-id]");
        const id = row?.dataset.productId;
        if (!id) return;
        const product = adminProducts.find((entry) => entry.id === id);
        if (!window.confirm(`Delete “${product?.name || id}” from the live catalogue?`)) return;
        await adminMutate(
          () => apiFetch(`/admin/products/${encodeURIComponent(id)}`, { method: "DELETE" }),
          "Product deleted from Firestore."
        );
        return;
      }

      const saveButton = event.target.closest("[data-admin-save]");
      if (saveButton) {
        const row = saveButton.closest("[data-product-id]");
        const id = row?.dataset.productId;
        if (!id) return;
        const mode = row.querySelector("[data-admin-mode]").value;
        const body = {
          price: Number(row.querySelector("[data-admin-price]").value),
          madeToOrder: mode === "made-to-order",
        };
        if (!body.madeToOrder) {
          body.stock = Number(row.querySelector("[data-admin-stock]").value || 0);
        }
        await adminMutate(
          () => apiFetch(`/admin/products/${encodeURIComponent(id)}`, {
            method: "PATCH",
            body: JSON.stringify(body),
          }),
          "Product updated."
        );
        return;
      }

      const orderButton = event.target.closest("[data-admin-order-save]");
      if (orderButton) {
        const card = orderButton.closest("[data-order-id]");
        const id = card?.dataset.orderId;
        if (!id) return;
        const body = {
          fulfillmentStatus: card.querySelector("[data-admin-fulfillment]").value,
          trackingNumber: card.querySelector("[data-admin-tracking]").value,
        };
        await adminMutate(
          () => apiFetch(`/admin/orders/${encodeURIComponent(id)}/fulfillment`, {
            method: "PATCH",
            body: JSON.stringify(body),
          }),
          "Fulfilment updated. The customer sees it live in Orders."
        );
      }
    });

    adminPage.addEventListener("submit", async (event) => {
      if (event.target.id !== "adminProductForm") return;
      event.preventDefault();
      const form = event.target;
      const data = new FormData(form);
      const madeToOrder = data.get("mode") === "made-to-order";
      const body = {
        name: String(data.get("name") || "").trim(),
        category: String(data.get("category") || "").trim(),
        subCategory: String(data.get("subCategory") || "").trim(),
        price: Number(data.get("price")),
        description: String(data.get("description") || "").trim(),
        images: normaliseAdminImageUrls(data.get("images")),
        madeToOrder,
      };
      if (!madeToOrder) body.stock = Number(data.get("stock") || 0);
      try {
        await apiFetch("/admin/products", { method: "POST", body: JSON.stringify(body) });
        form.reset();
        const modeSelect = document.getElementById("adminProductMode");
        const stockInput = document.getElementById("adminProductStock");
        if (modeSelect) modeSelect.value = "made-to-order";
        if (stockInput) {
          stockInput.value = "0";
          stockInput.disabled = true;
        }
        updateAdminImagePreview(document.getElementById("adminImagePreview"), "");
        setAdminUploadStatus(form, "No images uploaded yet.");
        adminNotice = "Product added to Firestore.";
        await loadAdminData();
      } catch (error) {
        adminLoading = false;
        adminError = error.message || "Couldn't add the product.";
        renderAdmin();
      }
    });

    adminPage.addEventListener("change", (event) => {
      if (event.target.matches("[data-admin-product-filter]")) {
        adminProductFilter = event.target.value;
        adminProductPage = 1;
        renderAdmin();
        return;
      }
      if (event.target.matches("[data-admin-order-status-filter]")) {
        adminOrderStatus = event.target.value;
        adminOrderPage = 1;
        renderAdmin();
        return;
      }
      if (event.target.id === "adminProductMode") {
        const stock = document.getElementById("adminProductStock");
        if (stock) {
          const made = event.target.value === "made-to-order";
          stock.disabled = made;
          if (made) stock.value = "0";
        }
        return;
      }
      if (event.target.matches("[data-admin-mode]")) {
        const row = event.target.closest("[data-product-id]");
        const stock = row?.querySelector("[data-admin-stock]");
        if (stock) {
          const made = event.target.value === "made-to-order";
          stock.disabled = made;
          if (made) stock.value = "";
        }
      }
    });

    adminPage.addEventListener("input", (event) => {
      const target = event.target;
      if (target.matches('[name="images"]')) {
        updateAdminImagePreview(document.getElementById("adminImagePreview"), target.value);
        return;
      }
      if (target.matches("[data-admin-images]")) {
        const row = target.closest("[data-product-id]");
        updateAdminImagePreview(row?.querySelector("[data-admin-image-preview]"), target.value);
        return;
      }
      const isProductSearch = target.matches("[data-admin-product-search]");
      const isOrderSearch = target.matches("[data-admin-order-search]");
      if (!isProductSearch && !isOrderSearch) return;
      if (isProductSearch) {
        adminProductQuery = target.value;
        adminProductPage = 1;
      } else {
        adminOrderQuery = target.value;
        adminOrderPage = 1;
      }
      clearTimeout(adminSearchTimer);
      adminSearchTimer = setTimeout(() => {
        if (!adminPage || adminPage.hidden) return;
        renderAdmin();
        const selector = isProductSearch ? "[data-admin-product-search]" : "[data-admin-order-search]";
        const input = adminPage.querySelector(selector);
        if (input) {
          input.focus();
          input.setSelectionRange(input.value.length, input.value.length);
        }
      }, 250);
    });
  }

  checkoutPage.addEventListener("input", (event) => {
    if (!event.target.closest("#checkoutForm")) return;
    const form = document.getElementById("checkoutForm");
    if (!form) return;

    const data = new FormData(form);
    checkoutDraft = {
      fullName: String(data.get("fullName") || "").trim(),
      phone: String(data.get("phone") || "").trim(),
      address: String(data.get("address") || "").trim(),
      city: String(data.get("city") || "").trim(),
      pin: String(data.get("pin") || "").trim(),
      note: String(data.get("note") || "").trim(),
    };
  });

  checkoutPage.addEventListener("submit", (event) => {
    if (event.target.id !== "checkoutForm") return;

    event.preventDefault();
    if (checkoutBusy || !API_CONFIGURED) return;

    const data = new FormData(event.target);
    checkoutDraft = {
      fullName: String(data.get("fullName") || "").trim(),
      phone: String(data.get("phone") || "").trim(),
      address: String(data.get("address") || "").trim(),
      city: String(data.get("city") || "").trim(),
      pin: String(data.get("pin") || "").trim(),
      note: String(data.get("note") || "").trim(),
    };

    startCheckout(checkoutDraft);
  });

  checkoutPage.addEventListener("click", (event) => {
    if (event.target.closest('[data-action="retry-worker"]')) {
      checkWorkerHealth();
      return;
    }

    if (!event.target.closest("#checkoutSignIn")) return;

    returnToCheckoutAfterAuth = true;
    goToHash("#account");
  });

  document.addEventListener("click", (event) => {
    if (!event.target.closest("[data-nav-dropdown]")) closeNavMenu();
    if (!event.target.closest("[data-dropdown]")) closeDropdowns();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      closeNavMenu();
      closeDropdowns();
      closeSearch();
      closeCartDrawer();
      closePolicy();
    }
  });

  window.addEventListener("hashchange", handleRoute);
  window.addEventListener("popstate", handleRoute);

  // Remove credentials left behind by the pre-Firebase demo. Firebase manages the real session.
  try {
    localStorage.removeItem("craftopia-account-v1");
    localStorage.removeItem("craftopia-session-v1");
  } catch {
    // Ignore storage failures.
  }

  cart = loadCart();
  cartNote = loadCartNote();

  updateCartBadge();
  updateProfileLink();

  onAuthStateChanged(auth, (user) => {
    currentUser = user;
    authReady = true;
    authBusy = false;
    authError = "";
    accountDataError = "";
    checkoutDraft = null;
    checkoutSuccess = null;
    checkoutError = "";
    checkoutBusy = false;
    accountOrders = [];
    ordersError = "";
    ordersLoading = false;
    updateProfileLink();

    if (user) {
      addresses = [];
      syncUserProfile(user);
      if (catalogState === "ready") {
        syncCartForUser(user);
      } else if (catalogState === "loading") {
        cartSyncPending = true;
      }
      loadAddressesFromFirestore(user.uid);
      refreshAdminStatus().then(() => {
        if (!currentUser || currentUser.uid !== user.uid) return;
        if (returnToAdminAfterAuth) {
          returnToAdminAfterAuth = false;
          goToHash("#admin");
          return;
        }
        if (location.hash === "#admin") showAdmin();
      });
    } else {
      cartSyncPending = false;
      clearTimeout(cartWriteTimer);
      stopOrdersListener();
      isAdmin = false;
      updateAdminLink();
      addresses = [];
      cart = loadCart();
      cartNote = loadCartNote();
      updateCartBadge();
      if (!cartPage.hidden) renderCart();
      if (!checkoutPage.hidden) renderCheckout();
    }

    if (user && returnToCheckoutAfterAuth) {
      returnToCheckoutAfterAuth = false;
      goToHash("#checkout");
      return;
    }

    if (location.hash === "#account") showAccount();
    else if (location.hash === "#checkout" && !checkoutPage.hidden) renderCheckout();
  });

  handleRoute();
  loadCatalogFromFirestore();
  if (API_CONFIGURED) checkWorkerHealth();
})();
