# Craftopia

An MVP storefront for resin art and craft supplies. The storefront is a plain static site — no build step and no npm install. Firebase Authentication/Firestore are loaded from the official Firebase CDN as ES modules. Checkout and order access run on a Cloudflare Worker so payments do not require Firebase Blaze.

This is a deliberate "vibe MVP": expect the direction, catalogue, and layout to change. The design north star is the product listing page at [theartssoul.com](https://theartssoul.com/collections/all) — navy announcement strip, centered logo, serif "Products" heading, warm-grey 4-up grid. Craftopia swaps the balloon logo for its wordmark, cuts the nav down to Browse + All Products, and puts the category list in a dropdown under All Products.

## Run it

```bash
cd /home/jash/resin_art
python3 -m http.server 8123
```

Then open **<http://localhost:8123>** — use `localhost`, not `127.0.0.1`, because only `localhost` is currently in Firebase's authorized domains. A local server is required because the app now uses ES modules (opening `index.html` directly will not work).

## What's here

| File | Purpose |
| --- | --- |
| `index.html` | Page shell: announcement bar, header, nav, collection section, footer |
| `css/styles.css` | All styling and responsive rules |
| `js/products.js` | Seed source for the Firestore catalogue (4 real made-to-order magazine products, each with a sample gallery) |
| `js/app.js` | Storefront, cart, auth, account dashboard, checkout, Orders tab, routing |
| `js/firebase-config.js` | Public Firebase client config (safe for the browser; no Admin/secret keys) |
| `js/app-check-config.js` | Public App Check reCAPTCHA v3 site key (+ optional local debug token) |
| `js/api-config.js` | Worker API base URL (`http://localhost:8787` on localhost/127.0.0.1, deployed Worker in production) |
| `worker/` | Cloudflare Worker: Razorpay checkout, atomic stock transactions, webhooks, order reads, Firestore REST, cron stock sweep |
| `firestore.rules` | Security rules for products, profiles, addresses, cart, and orders |
| `assets/magazines/` | 44 magazine sample photos grouped into 4 gallery products |
| `Website/` | Original magazine page folders supplied by the shop (untouched source) |
| `assets/favicon.svg` | Colour-dot favicon |

## Add a product

Open [`js/products.js`](js/products.js) and copy an existing object:

```js
{
  id: "mothers-day-magazine",
  name: "Mother's Day Magazine",
  price: 449,
  category: "Magazines",
  subCategory: "Mother's Day Magazine",
  subSlug: "mothers-day",
  addedAt: "2026-11-30",
  madeToOrder: true,
  image: "assets/magazines/mothers-day/edition-1.jpg",
  images: ["assets/magazines/mothers-day/edition-1.jpg"],
  description: "Long copy shown on the product page.",
  art: "magazine",
  palette: ["#f7e8e2", "#e7c3bb", "#b97b6d", "#fdf4f0"],
}
```

- `category` must match a category-menu label exactly; the current menu contains **Magazines** and its four sub-categories.
- `addedAt` controls ordering — later dates appear first on **Browse**.
- `soldOut: true` shows the "Sold out" badge.
- `stock` is the number of units available. Checkout decrements it atomically and refuses any order that would take it below zero. **A missing `stock` field is treated as 0 (sold out)**, never as unlimited stock, so add one to every stocked product.
- `madeToOrder: true` skips stock entirely: the product is never sold out, never decremented, and never blocked by the 15-minute hold. Ignore `stock` for these.
- `image` (optional) is a relative cover path such as `assets/magazines/mothers-day/edition-1.jpg`; `images` (optional) is the full gallery array and its first item is the cover. `description` (optional) is the long copy shown on the product page. `subCategory` / `subSlug` (optional) power the Magazines filters and `?sub=` URLs.
- `art` picks a line icon: `thali`, `hanging`, `card`, `magazine`, `nameplate`, `frame`, `keychain`, `sipper`, `wick`, `jar`, `box`, `mold`, `pigment`, `flakes`, `cups`, `art`.
- `palette` is the four-colour resin-pour background of the card (also the fallback when there is no `image`).

The catalogue contains only the **4 made-to-order magazine products** — one per folder under `Website/`.

Magazine products use the sample photos under `assets/magazines/` in a multi-image gallery.

**Firestore catalogue:** the storefront reads `products` from Firestore; `js/products.js` is the seed source and is not a runtime fallback. The checkout Worker always reads Firestore, so seed products before testing checkout. See the Worker section below.

### Magazines (made to order)

The `Website/` folder holds four sets of sample page images. **Each folder is one product**, and every photo inside it is a gallery sample of that product:

| Product | Slug | Sample images | Price |
| --- | --- | --- | --- |
| Mother's Day Magazine | `mothers-day-magazine` | 8 | ₹449 |
| Anniversary Magazine | `anniversary-magazine` | 16 | ₹669 |
| Birthday Magazine | `birthday-magazine` | 8 | ₹449 |
| Valentine's Love Magazine | `valentines-love-magazine` | 12 | ₹559 |

- Images are copied to `assets/magazines/<slug>/edition-<n>.jpg` so the paths are URL-safe and the extension matches the bytes (the originals in `Website/` are JPEG data with a `.PNG` name). The originals are left untouched.
- Products are generated in [`js/products.js`](js/products.js) from `MAGAZINE_GROUPS`; each group stores an `images` array. The first image is the card cover; the product page shows the rest as clickable thumbnails with previous/next arrows.
- Change a group's image list, price, or description there, then re-seed.
- Every magazine is `madeToOrder: true`: no stock field, never sold out, never decremented, and no 15-minute hold.
- Shareable URLs: `?category=magazines`, `?category=magazines&sub=<slug>`, and `?product=<product-id>` (e.g. `?product=mothers-day-magazine`).
- The product page shows the gallery, `Magazines · <sub-category>`, the price in ₹, quantity, Add to cart, Buy it now, the full description with a "How to customise" callout, and a Share button that copies the product URL and shows a "Link copied!" toast.
- A **You might also like** section below the product shows up to four available products ranked by same sub-category, same category, name/category token overlap, price band, made-to-order match, and sales. It excludes the current product and sold-out items; it is content-based and does not collect customer behaviour.
- The seed script removes the legacy `*-magazine-edition-*` documents (one per sample image) and carries their `salesCount` forward to the consolidated product.
- The magazine products live in the same `products` collection; the Worker treats them as made-to-order automatically.

### Checkout & Orders

Checkout requires Google sign-in. The cart's **Check out** button sends the user to a checkout form (address + phone + note) and then Razorpay Standard Checkout.

- The browser sends only product IDs/quantities, address, and note
- The Worker reads prices **and stock** from Firestore and, in **one read-write Firestore transaction**, recalculates subtotal/total in paise, decrements `stock` for every stocked line, and creates the `pending_payment` order. Made-to-order lines are skipped. If any stocked line cannot be covered, nothing is written and checkout fails with `out_of_stock`
- A pending order holds its stock for **15 minutes**. If no payment is captured in that window, the cron-triggered stock sweep returns the units to the catalogue and marks the order `expired`. Orders made only of made-to-order lines get no `stockReleaseAt` field at all, so the sweep never touches them
- If Razorpay order creation (or persisting its id) fails, the hold is released immediately and the order is marked `payment_failed`
- Shipping is a flat **₹120** on every order, enforced by `Store.reserveOrder` / `computeOrder`; the cart drawer, cart, checkout, invoice, and server totals all show it
- No GST/tax line is shown anywhere in the storefront, cart, checkout, invoice, or order cards until the business has a GSTIN. `GST_PERCENT` stays at `"0"` in `worker/wrangler.toml`, so the server total is exactly **subtotal + ₹120 shipping**. The GST calculation remains in the backend for future use, but the customer bill shows only Subtotal, Shipping, and Total.
- Every product page, checkout summary, post-payment confirmation, order card, and invoice says **“Ships & delivers within 15 days”**
- The client never marks an order paid. It calls `/checkout/verify`; the Worker verifies the Razorpay signature and fetches the captured payment from Razorpay. The webhook is the asynchronous authority
- The cart is cleared only after the server confirms a paid order. The client clears its in-memory cart only after `/orders/:id` or `/checkout/verify` reports `paid`
- The Orders tab loads the signed-in user's orders from the authenticated Worker endpoint and subscribes to the owner-readable Firestore order documents, so admin fulfilment changes appear live. Each order card shows the fulfilment status, tracking number, the 15-day delivery notice, and a **View invoice** button (printable invoice with items, address, shipping, and total)
- Client-supplied prices, totals, and statuses are ignored. Firestore rules deny all client writes to `orders` and `products`
- If a capture arrives after the 15-minute hold expired, the payment is still honoured (the money is real) but the order is flagged `stockConflict: true` for manual stock reconciliation. Refunds and cancellations do not restock automatically
- App Check can be enforced on `/checkout/*` and `/orders*`; when enabled, requests without a valid Firebase App Check token are rejected with `app_check_required`

If the Worker is not running, a banner above the header explains how to start it (`cd worker && npm install && npm run dev`), with Retry and dismiss buttons. Browsing, search, the cart, and the bag drawer keep working; the checkout form shows a local-preview note and the Pay button stays disabled until the Worker responds. Order history shows an unavailable state instead of failing silently.

## Views

The top nav is **Browse** and **All Products ▾**. The All Products menu also contains **Magazines** and its four sub-categories (Mother’s Day, Anniversary, Birthday, Valentine’s Love).

- **Browse** — every product, ordered by **Featured / Best Selling**: products with a higher `salesCount` first, then a deterministic, per-session shuffle that interleaves categories and sub-categories so the grid does not clump by folder. The order is stable during the session and reshuffles in a new session.
- **All Products** — the full catalogue, alphabetical by default. Choosing a category or magazine sub-category filters the grid and swaps the heading. Magazine URLs are shareable: `?category=magazines` and `?category=magazines&sub=<slug>`.

Both views support the Availability filter, Price filter, and all six sort options (Featured, Newest, A–Z, Z–A, price low/high). The product count updates as you filter. Magazines category/sub-category choices are reflected in the URL; other category choices are in memory, so a refresh returns to the unfiltered All Products view.

### Mobile-first interface

The storefront is designed phone-first and progressively enhanced for larger screens:

- Compact **sticky header** with 44px search/bag/profile targets
- **All Products** opens as a scrollable bottom sheet with a dimmed backdrop; the page behind is scroll-locked
- **Full-screen search** with a pinned input and a bottom hint
- Magazine sub-categories become a **horizontal swipe strip**
- **2-column product grid** on phones, 3 columns on tablets, 4 on desktop; prices align at the bottom of each card
- Product detail media runs **edge to edge** on phones, with quantity and buy actions below it
- **Full-width bag drawer**, bottom-sheet policy dialogs, and two-column footer links with larger tap targets
- Inputs use a 16px mobile font size to avoid iOS focus zoom

### Search

The header search icon opens a modal search panel. Typing filters the catalogue live by product name, category, sub-category, or description. The top 10 matches show a thumbnail, category · sub-category, and ₹ price, and open the product directly. Enter opens the first match, Escape closes the panel, and choosing a result closes it.

### Footer policies

Refund policy, Shipping, Privacy policy, Terms of service, Legal notice, and Contact information are in the site footer (and the account/auth footers). Each opens a modal with copy tailored to Craftopia’s handmade resin pieces and made-to-order magazines.

### Product detail

Clicking any product card opens an in-page detail view at `?product=<id>` (for example `?product=mothers-day-magazine`), so a product can be linked to or refreshed directly. The legacy `#product/<id>` form also works. It includes:

- Large product image (magazines) or generated artwork, category label, title, and price in ₹
- A gallery for multi-image products: clickable thumbnails plus previous/next arrows and an image counter
- A working quantity stepper
- Add to cart (adds the chosen quantity and immediately opens the slide-out bag drawer) and Buy it now (adds the quantity and goes straight to the checkout view)
- The full description, with a "How to customise" callout for made-to-order pieces
- Pickup availability for ready-made pieces, and a Share button that copies the direct product URL and shows a "Link copied!" toast
- A back link that returns to the listing it came from (the category/sub-category URL for magazines)

Magazine links survive a refresh and can be shared; the back link restores the selected sub-category.

### Cart and bag drawer

The bag icon in the header opens the slide-out **bag drawer** on any page and shows the cart badge with the total quantity. **Add to cart** on a product also opens the drawer immediately. The drawer includes:

- Product rows with image/artwork, name, unit price, quantity − / + controls, remove, and line total
- A live subtotal
- **Proceed to Checkout** (opens the checkout view, which asks the visitor to sign in if needed)
- **View full cart**, linking to the full cart page at `#cart`

The full cart page adds the editable "Order special instructions" box, the estimated total, and the same checkout button. **Buy it now** on a product skips the cart page and takes the visitor straight to checkout.

Guest carts live in `localStorage` (`craftopia-cart-v1`, `craftopia-cart-note`). Signed-in carts live in Firestore and merge the guest cart at sign-in. Prices are recalculated from the catalogue, not stored in the cart itself.

### Account — Google Sign-In and dashboard (Firebase)

The profile icon in the header opens `#account`:

- **Signed out:** a Continue with Google button, the newsletter checkbox, and the terms note
- **Signed in:** a minimal account dashboard with its own header and policy footer
  - **Orders** (default): a Welcome / Ready to shop? card with a product collage, a **Shop now** button that returns to Browse, the user's recent orders (live), fulfilment/tracking, 15-day delivery, and printable invoices
  - **Profile:** Contact (real Google email), Addresses (add/remove), Delete account, Sign out, and Sign out of all devices
  - The top-right profile icon jumps straight to the Profile tab
- New Google users get a Firebase Auth user record automatically on first sign-in
- The app also writes a profile document to Firestore (`users/{uid}`) on sign-in
- Session persistence and token refresh are managed by the Firebase client SDK; app code does not store fake sessions
- The sign-in newsletter checkbox is saved locally in `localStorage` (`craftopia-newsletter`) only — no mailing-list integration
- Addresses are stored in Firestore (`users/{uid}/addresses`) and load when the account page opens
- Signed-in carts and special instructions are stored in Firestore (`users/{uid}/cart/current`); guest carts remain in `localStorage` and merge into the account’s cart at sign-in
- Products are live-streamed from Firestore (with `js/products.js` as an offline fallback) and order documents are live for the signed-in owner; profile/address data loads on sign-in/account open
- The contact email is managed by Google; Edit shows an explanatory note instead of allowing an email change
- **Delete account** asks for confirmation, calls the authenticated `DELETE /account` Worker route to remove the profile, saved addresses, and cart documents, then signs out. Historical orders are retained for fulfilment/tax and the Firebase Auth user is not deleted, so signing in again creates a fresh profile
- **Sign out of all devices** is UI-only for now: revoking every refresh token requires Firebase Admin on a trusted backend. **Sign out** ends the current browser session
- Footer policy links open in-app modals with Craftopia-specific copy (refund, shipping, privacy, terms, legal notice, contact); have the wording reviewed before launch
- The public client config lives in [`js/firebase-config.js`](js/firebase-config.js). It is safe for browser code; never add an Admin SDK/service-account key there

### Admin dashboard (`#admin`)

Set `ADMIN_EMAILS` in [`worker/wrangler.toml`](worker/wrangler.toml) to a comma-separated list (currently `gangwaljash17@gmail.com,craftopia2307@gmail.com`). The list is server-side only; the browser calls `GET /admin/me` after sign-in and shows the **Admin** button in the account header only when the authenticated email matches. Direct visits to `#admin` are checked by the Worker again.

- **Products** — add a product with title, category, sub-category, ₹ price, description, image URLs, and either **Made to order** or **Fixed stock quantity**; edit price/stock/mode; delete from live Firestore. Admin-created products are marked `source: "admin"` so the seed script preserves them
- **Product images** — the admin accepts public direct image URLs (one per line) and direct multi-file uploads. The **Upload Images from Computer** control sends each selected image to Cloudinary (`w21tmmau`, unsigned preset `products`), shows upload progress, and appends the returned `secure_url` to the product. Thumbnails can be removed or set as the cover before saving, and **Edit all** opens a full product editor for every field. Google Drive share links are converted to direct `lh3.googleusercontent.com` URLs automatically in the editor and at storefront render time, but the Drive file must be shared as **Anyone with the link**. Google Photos share pages and incomplete Cloudinary URLs are flagged in the editor because browsers cannot render them as images; use a full Cloudinary/ImageKit/Firebase Storage URL or upload the file directly. Broken images fall back to an “Image unavailable” placeholder
- **Admin search/ops** — product search and availability filters, low-stock/sold-out KPIs, paid-order badge, order search and payment-status filters, pagination, and CSV order export
- **Categories** — new categories and magazine sub-categories added through admin appear automatically in the All Products menu; dynamic category URLs are supported
- **Tracking** — the admin tracking field accepts a number or a short URL; customers get a **Track shipment** link when a URL is present. The invoice can be printed or saved as PDF from the browser
- **SEO** — product pages update the canonical URL, description, Open Graph/Twitter metadata, and Product JSON-LD; the home page carries Organization JSON-LD
- **Orders** — newest first, with customer name, phone, full address, items, payment status, and a fulfilment dropdown (`Processing / Crafting`, `Shipped`, `Delivered`) plus a tracking input. Saves to Firestore; the customer's Orders tab updates live
- Both `gangwaljash17@gmail.com` and `craftopia2307@gmail.com` are in `ADMIN_EMAILS`; add/swap comma-separated addresses there and redeploy to change access
- Every admin endpoint (`GET /admin/products`, `POST/PATCH/DELETE /admin/products…`, `GET /admin/orders`, `PATCH /admin/orders/:id/fulfillment`) requires a valid ID token whose email is in `ADMIN_EMAILS`
- Storefront products are live-streamed: an admin add/edit/delete appears without a page reload. `js/products.js` remains the offline fallback for the four built-in magazines

**Test locally**

0. Publish the Firestore rules from [`firestore.rules`](firestore.rules) first — production mode starts with deny-all rules, so sync will fail until they are published
1. Run `python3 -m http.server 8123` and open **<http://localhost:8123>**
2. Add a product to the cart as a guest; leave it there
3. Click the profile icon → **Continue with Google**
4. Choose a Google account; the popup closes and the **Orders** tab opens by default. The guest cart should merge into your account cart (check the bag badge)
5. Open the **Profile** tab: verify the real email; try Add/Remove address
6. Refresh — you should still be signed in and land back on Orders, with your cart and addresses intact
7. Sign in from another browser/device: the same Firestore cart and addresses should load
8. Click **Sign out** — you return to the Google sign-in screen
9. With the Worker running, the Firestore catalogue seeded, and Razorpay **test-mode** secrets configured, use **Check out** to test the payment flow (see the Worker section)

Popup errors (blocked popup, unauthorized domain, provider not enabled) appear inline on the sign-in screen. Firestore permission errors are logged in the console and, for addresses/profile, shown inline on the Profile tab.

**Before production**

- **Firebase Console → Authentication → Settings → Authorized domains**: add your production host(s), e.g. `craftopia.com` and `www.craftopia.com` (keep `localhost` for dev)
- **Google Cloud Console → APIs & Services → OAuth consent screen**: set the app name and support email. If the app is External and still in **Testing**, only added test users can sign in — add testers or publish the app
- If Google rejects the popup origin on a custom domain, open **Google Cloud Console → APIs & Services → Credentials → OAuth 2.0 Client IDs**, select the web client auto-created by Firebase, and add the production origin under **Authorized JavaScript origins** (keep `http://localhost` for dev)
- Serve over HTTPS
- If the Firebase API key has referrer/API restrictions, add the production domains
- **Firebase App Check (recommended):** register the web app with reCAPTCHA v3, put the site key in [`js/app-check-config.js`](js/app-check-config.js), set `APP_CHECK_ENABLED = "true"` in [`worker/wrangler.toml`](worker/wrangler.toml), and add the production origin. Optionally enable App Check enforcement for Firestore in the console too — the client SDK already sends attestation once initialized
- Add real Terms of Service and Privacy Policy pages before launch

**Not implemented:** order confirmation emails, refunds/cancellations, all-device sign-out, contact email editing, providers other than Google, and account deletion. Order history requires the Worker to be running or deployed. Checkout prefills the first saved address when it is loaded; a saved-address picker is not built yet.

## Checkout backend — Cloudflare Worker

The backend lives in [`worker/`](worker/) and runs on the Cloudflare Workers free plan. It does **not** use Firebase Cloud Functions and does **not** require Blaze.

Endpoints:

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| POST | `/checkout/create` | Firebase ID token | Validate cart/address, read Firestore prices, create pending order + Razorpay order |
| POST | `/checkout/verify` | Firebase ID token | Verify Razorpay payment signature, fetch captured payment, mark paid + clear cart |
| POST | `/webhooks/razorpay` | Razorpay signature | Idempotent `payment.captured` / `payment.failed` processing |
| GET | `/orders` | Firebase ID token | List only the caller's orders |
| GET | `/orders/:id` | Firebase ID token | Read only the caller's order |
| GET | `/health` | Public | Service status plus `shippingPaise` and `gstPercent` |
| GET | `/admin/me` | Firebase ID token | Whether the caller's email is in `ADMIN_EMAILS` |
| GET | `/admin/products` | Admin ID token | List every product |
| POST | `/admin/products` | Admin ID token | Create a product |
| PATCH | `/admin/products/:id` | Admin ID token | Edit price/stock/mode/details |
| DELETE | `/admin/products/:id` | Admin ID token | Delete a product |
| GET | `/admin/orders` | Admin ID token | List all orders, newest first |
| PATCH | `/admin/orders/:id/fulfillment` | Admin ID token | Save fulfilment status + tracking |
| DELETE | `/account` | Firebase ID token | Delete the caller's profile, addresses, and cart; signs out client-side |

Security properties:
- Firebase ID tokens are verified against Google's JWKS in the Worker
- Firestore is accessed through the REST API with a **service-account key that is a Worker secret**, not a browser credential
- Razorpay key secret and webhook secret live only in Worker secrets
- Client prices, totals, and order statuses are ignored
- Orders are written only by the Worker service account; Firestore rules deny client writes
- Stock is decremented and the order created atomically in a Firestore read-write transaction; stock is released by a separate idempotent transaction
- Webhook and checkout signatures are verified with HMAC SHA-256; webhook events are written with create-only idempotency keys
- Firestore rules validate allowed fields, types, lengths, and bounds for profiles, addresses, and cart documents, and block every client write to products, orders, and payment/admin fields
- App Check tokens are verified locally against Google's App Check JWKS when `APP_CHECK_ENABLED` is on
- Rate limiting is best-effort per Worker isolate (free plan has no Durable Objects)

### Local setup (not deployed)

```bash
cd /home/jash/resin_art/worker
npm install
cp .dev.vars.example .dev.vars
# Fill .dev.vars with the real service account JSON and Razorpay test secrets.
npm run dev
```

`wrangler dev` serves the Worker at `http://localhost:8787`, which matches [`js/api-config.js`](js/api-config.js) on localhost/127.0.0.1. Production uses the deployed Worker. `ALLOWED_ORIGINS` in `wrangler.toml` allows the local site and the live domains:

Set:
- `RAZORPAY_KEY_ID` in [`worker/wrangler.toml`](worker/wrangler.toml) — replace `rzp_test_REPLACE_ME`; this value is public
- `FIREBASE_SERVICE_ACCOUNT_JSON` — Firebase Console → Project settings → Service accounts → Generate new private key. Keep the JSON out of the repo. Service-account key creation may be blocked by a Google org policy; that is not a Spark billing issue
- `RAZORPAY_KEY_SECRET` — Razorpay test-mode key secret
- `RAZORPAY_WEBHOOK_SECRET` — a long random secret you choose

For deployment later:

```bash
npx wrangler secret put FIREBASE_SERVICE_ACCOUNT_JSON
npx wrangler secret put RAZORPAY_KEY_SECRET
npx wrangler secret put RAZORPAY_WEBHOOK_SECRET
npx wrangler deploy
```

`wrangler deploy` also publishes the cron trigger from `wrangler.toml`, so the 15-minute stock sweep starts running as soon as the Worker is deployed.

Then update `API_BASE_URL` in `js/api-config.js` to the deployed `workers.dev` URL, add the production origin to `ALLOWED_ORIGINS`, and add the Razorpay webhook URL `https://<worker>.<subdomain>.workers.dev/webhooks/razorpay` with events `payment.captured` and `payment.failed`. Razorpay cannot reach `localhost`, so webhook testing requires a deployed Worker or a public tunnel; the `/checkout/verify` path can confirm payments locally.

### Current live deployment

- Frontend: `https://thecraftopia.in` (Vercel) and `https://www.thecraftopia.in`
- Worker: `https://craftopia-api.gangwaljash17.workers.dev`
- Webhook URL: `https://craftopia-api.gangwaljash17.workers.dev/webhooks/razorpay`
- Dashboard events: `payment.captured`, `payment.failed`
- `ALLOWED_ORIGINS`: both live domains plus `http://localhost:8123` and `http://127.0.0.1:8123`

The frontend switches API endpoints at runtime: localhost/127.0.0.1 uses `http://localhost:8787`, every other host uses the deployed Worker. The local-preview developer banner is suppressed off localhost; production visitors get a neutral "Checkout is temporarily unavailable" message with a retry button instead.

The checked-in Razorpay key is a **test-mode** key (`rzp_test_…`). To accept real payments, replace `RAZORPAY_KEY_ID` in `wrangler.toml` and the `RAZORPAY_KEY_SECRET` / `RAZORPAY_WEBHOOK_SECRET` Worker secrets with live-mode values, and update the Razorpay webhook secret in the dashboard to match.

### Seed the catalogue (one-time, writes to Firestore)

The checkout Worker reads `products` from Firestore. Seed the 4-product catalogue with the service account:

```bash
cd /home/jash/resin_art/worker
GOOGLE_APPLICATION_CREDENTIALS=/absolute/path/service-account.json npm run seed
```

Alternatively set `FIREBASE_SERVICE_ACCOUNT_JSON` in the environment. This is not a deployment and does not require Blaze.

### Stock, holds and expiry

`products.stock` is the only inventory number; there is no separate reservation ledger. Made-to-order products (`madeToOrder: true`) have no stock field and are excluded from every step below.

- **Reserve** — `POST /checkout/create` opens a Firestore read-write transaction, reads every product, recalculates the order, checks `stock >= quantity` for stocked lines, writes `stock - quantity`, and creates the `pending_payment` order with `stockReleaseAt = now + 15 min`. Any failure aborts the whole transaction, so stock and the order can never disagree.
- **Made to order** — lines with `madeToOrder: true` are never stock-checked or decremented. If every line is made-to-order, the order gets no `stockReleaseAt` field at all, so the sweep never selects it and payment is never blocked by the 15-minute hold.
- **Pay** — `payment.captured` (webhook or `/checkout/verify`) marks the order paid and clears `stockReleaseAt`; the units stay sold.
- **Release** — a cron trigger (`* * * * *`) calls `releaseExpiredReservations`, which selects orders where `stockReleaseAt <= now` (single-field index; no composite index needed) and, for each one, atomically adds the units back, sets `status: "expired"` and `stockReleased: true`, and clears `stockReleaseAt`. Made-to-order lines are skipped. The transaction re-reads the order, so duplicate sweeps, concurrent webhooks, or retries cannot double-restock.
- **Failed payment** — `payment.failed` marks the order failed but keeps the hold, so the customer can retry the same Razorpay order within 15 minutes. The sweep releases it afterwards.
- **Provider failure** — if the Razorpay order cannot be created, the hold is released immediately and the order becomes `payment_failed`.
- **Late capture** — if a payment is captured after the hold expired, the order is still marked paid and `stockConflict: true` is recorded for manual reconciliation.

The built-in catalogue contains four made-to-order magazines, all seeded with no stock field. The seed removes legacy/demo product documents but preserves products created by the admin dashboard (`source: "admin"`).

`wrangler dev` only runs scheduled handlers with `--test-scheduled`. Trigger the sweep locally with:

```bash
npx wrangler dev --test-scheduled
curl "http://localhost:8787/__scheduled?cron=*+*+*+*+*"
```

### Firebase App Check

The Worker can require a valid Firebase App Check token on `/checkout/*`, `/orders`, and `/orders/:id` (webhooks and `/health` are exempt). Tokens are verified locally against `https://firebaseappcheck.googleapis.com/v1/jwks` — no extra Google API scope or Admin SDK needed. `GET /health` reports whether enforcement is on.

It ships **off** (`APP_CHECK_ENABLED = "false"`) so local checkout keeps working before you create a reCAPTCHA key. To turn it on:

1. Firebase Console → **App Check → Apps → your web app → reCAPTCHA v3**, register the site, and copy the **site key**.
2. Put the site key in [`js/app-check-config.js`](js/app-check-config.js) (`APP_CHECK_SITE_KEY`). The client then initializes App Check and sends `X-Firebase-AppCheck` on every Worker call.
3. Set `APP_CHECK_ENABLED = "true"` in [`worker/wrangler.toml`](worker/wrangler.toml). `APP_CHECK_APP_ID` is already set and binds tokens to this web app.
4. Local development: register a **debug token** under App Check → Apps → Manage debug tokens and put it in `APP_CHECK_DEBUG_TOKEN` in the same config file.
5. Add the production origin to the reCAPTCHA key's allowed domains and reload the page.

If enforcement is on and the client has no site key, checkout fails closed with `app_check_required` instead of silently skipping verification.

### Tests

```bash
cd /home/jash/resin_art/worker
npm test
```

Current suite: **58 tests passing** (57 cases; Node also counts `test/helpers.js` as a file-level pass), covering server-price calculation, tampered prices, unauthenticated checkout, forged/invalid signatures, duplicate webhooks, failed payments, unauthorized order access, rate limiting, CORS, Firebase token verification, Firestore value encoding, atomic stock reservation and release, the 15-minute expiry sweep, Firestore transaction retries, transactional payment-event idempotency, made-to-order stock bypass, flat shipping, paid-order `salesCount` increments, and App Check token verification/enforcement. These tests use mocked Firestore/Razorpay/Google endpoints. **They do not prove a live Razorpay/Google integration works; that requires test keys and a deployed or tunneled Worker.**

### Free-tier limits and limitations

- Cloudflare Workers Free (as of Oct 2026): **100,000 requests/day, 10 ms CPU/invocation, 50 subrequests/request, 128 MB memory**. No commercial-use restriction was found in Cloudflare’s limits/pricing docs, but verify the terms yourself before launch.
- CPU is the tightest constraint. Google JWKS and Firestore OAuth tokens are cached per isolate; cold isolates do more work. Exceeding CPU fails the request; it does not bill overage.
- Firestore Spark: **50k reads, 20k writes, 20k deletes/day**, 1 GiB storage, 10 GiB/month egress. Once exhausted, operations fail for the day/month; no overage billing.
- Rate limiting is per isolate, not globally coordinated. Production-grade distributed limits need paid Durable Objects/WAF or a durable external limiter.
- Stock is decremented when an order is created and released 15 minutes later if it is still unpaid. The cron sweep runs every minute and releases at most **5 expired holds per run** (to stay inside the Worker's 50-subrequest limit), so a large backlog drains over a few minutes. Refunds/cancellations do not restock automatically.
- The cron trigger requires a deployed Worker (or `wrangler dev --test-scheduled`) to run; abandoned orders keep their hold until it does.
- Products and the signed-in user's orders are live across devices; profile/address/cart data still load on sign-in or account open.
- Abandoned checkouts leave pending orders; there is no cancel/expiry job yet.
- No refunds, shipping-carrier integration, custom emails, or new-order alert emails. The repo currently has no email provider/API key configured; adding order-alert delivery requires a provider secret and a verified sender address. Both admin addresses can access the Orders dashboard.
- The Worker and Vercel storefront are deployed. Razorpay remains in test mode until live keys are set.

**Expected costs:** Cloudflare Workers Free ₹0; Firestore within Spark quotas ₹0; Razorpay test mode ₹0. Production Razorpay charges transaction fees (plus applicable taxes); we have not enabled production. No Firebase Blaze or paid Cloudflare plan is used.

## Data storage

### What is stored where

| Data | Stored in | Cross-device? |
| --- | --- | --- |
| Google account (UID, email, provider, timestamps) | Firebase Authentication | Yes — managed by Firebase |
| Profile (email, displayName, photoURL) | Firestore `users/{uid}` | Yes |
| Login session | Firebase Auth browser persistence | Same browser |
| Product catalogue | Firestore `products/{productId}`; `js/products.js` is the seed source | Yes |
| Cart items + special instructions | Firestore `users/{uid}/cart/current` when signed in; `localStorage` for guests | Signed-in: yes, after refresh/reopen |
| Addresses | Firestore `users/{uid}/addresses/{addressId}` | Yes |
| Orders | Firestore `orders/{orderId}`, written only by the Cloudflare Worker | Yes, via the Orders tab |
| Newsletter checkbox | `localStorage` (`craftopia-newsletter`) | No |

Guest carts live in `localStorage` (`craftopia-cart-v1`, `craftopia-cart-note`). When a guest signs in, the local cart is merged into the Firestore cart and the local keys are cleared. Signed-in cart and address data is loaded on sign-in/account open; there is no live cross-device listener, so another device sees changes after refreshing or reopening.

Firestore is initialized with persistent local cache (`persistentLocalCache` + multi-tab manager), so recent writes can survive an offline close and sync when connectivity/auth returns.

No passwords are stored (Google handles authentication), and card details must never be stored in Firestore.

### Firestore model

```
products/{productId}
  name, pricePaise, category, subCategory, subSlug, addedAt, soldOut, stock,
  madeToOrder, salesCount, description, image, images, art, palette, active,
  source? ("admin" is preserved by the seed), createdAt, updatedAt

users/{uid}
  email, displayName, photoURL, createdAt, updatedAt

users/{uid}/addresses/{addressId}
  fullName, phone, address, city, pin, createdAt, updatedAt

users/{uid}/cart/current
  items: [{ id, quantity }], note, updatedAt

orders/{orderId}
  userId, email, items: [{ productId, name, unitPricePaise, quantity, lineTotalPaise, madeToOrder }],
  subtotalPaise, shippingPaise, taxPaise, gstPercent, totalPaise, currency,
  shippingAddress, note, status, paymentProvider, razorpayOrderId,
  razorpayPaymentId, failureCode?,
  fulfillmentStatus ("processing" | "shipped" | "delivered"), trackingNumber,
  stockReserved, stockReleased, stockReleaseAt, stockReleasedAt?, stockConflict?,
  createdAt, updatedAt, paidAt?, deliveredAt?

orderEvents/{eventHash}   // Worker-only idempotency records
```

- The cart stores product IDs and quantities; prices come from Firestore `products`.
- Order item names/prices are snapshots taken by the Worker at order creation; `madeToOrder` is snapshotted too so a release never restocks it.
- `stock` is decremented inside the same transaction that creates the order. `stockReleaseAt` is the 15-minute deadline; the sweep clears it to `null` as it releases the hold, so an index-free range query on it never re-visits released orders. A made-to-order-only order has no `stockReleaseAt` field. `stockConflict` is set when a payment is captured after the hold was released.
- `subCategory` / `subSlug` drive the Magazines filters and `?sub=` URLs; `image` is a relative path under `assets/`, and `description` is shown on the product page.
- `salesCount` is the number of paid units. Each paid order increments it inside the payment transaction (once per event key, never for a duplicate/verify+webhook pair), and the seed keeps the larger of the stored, seed, and carried-over legacy magazine values so re-seeding never resets best-sellers. Edit it manually in Firestore to feature a product.
- Never store card numbers, CVV, or payment secrets. Razorpay handles card data; only payment IDs/status are stored.

### Firestore rules

The database was created in **production mode**, which starts with deny-all rules. The app will get permission errors until you publish rules.

1. Firebase Console → **Firestore Database → Rules**
2. Copy the contents of [`firestore.rules`](firestore.rules)
3. Publish

The included rules allow public read of `products`; a signed-in user to read/write only their own `users/{uid}` document, addresses, and cart; and owner-only reads of orders. Every writable collection is validated field by field:

- **Profile / address / cart** writes must use only the documented field names (`keys().hasOnly(...)`), include the required fields, and match type, length, and range limits — cart `items` must be a list of at most 25 entries, note ≤500 chars, timestamps are real timestamps, phone/PIN match their patterns.
- Firestore rules cannot iterate a list, so per-line cart item shape and the 1–99 quantity range are enforced by the Worker at checkout (`validateCheckoutBody`), not by rules. A tampered cart document therefore cannot produce an invalid order; rules still pin the cart document shape and line count.
- **Admin and payment fields are never client-writable.** `products` (price, stock, `active`, `soldOut`) and `orders` (status, totals, stock, Razorpay ids) reject every client write; the Worker's service account bypasses rules. Profile writes cannot add `role`/`isAdmin`-style fields, and the profile email must match the verified Google token when present.
- Carts can only be written at `users/{uid}/cart/current`, and only the Worker (service account) can delete them.

The Worker uses a service account, which bypasses rules, for order creation, stock updates, payment updates, admin product/order operations, and account deletion. App Check enforcement is available (see below) and recommended before launch.

Orders are created and updated only by the Worker; do not add client order writes.

## MVP boundaries

The following are intentionally not implemented yet:

- Live payment mode: Razorpay remains in test mode until live keys are set
- Automatic restocking on refunds/cancellations (stock is only returned by the 15-minute unpaid-order sweep, or manually)
- Abandoned-order cancellation/expiry, refunds, and custom/order-alert emails
- Live cross-device listeners for profile/address/cart data; products and orders are live
- Distributed rate limiting; the free Worker limiter is per isolate
- All-device sign-out (needs a backend) and contact email editing (Google-managed)
- Email/password or providers other than Google
- Legal review of the policy modal copy (the modals are real; have the wording checked before launch)
- Standalone collection pages for categories other than Magazines (Magazines uses `?category=magazines` / `?sub=`)
- Account deletion/data export

To change products, update Firestore `products` (or edit `js/products.js` and re-run the seed script). The storefront reads the catalogue from Firestore; `js/products.js` is only used by the seed script. Checkout always requires seeded Firestore products.
