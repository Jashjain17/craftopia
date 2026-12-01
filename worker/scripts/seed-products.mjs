import { existsSync, readFileSync } from "node:fs";
import { MAGAZINE_GROUPS, PRODUCTS } from "../../js/products.js";
import { getGoogleAccessToken } from "../src/google-auth.js";
import { FirestoreRest } from "../src/firestore.js";

function loadServiceAccount() {
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    return JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
  }

  const path = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (!path) {
    throw new Error(
      "Set GOOGLE_APPLICATION_CREDENTIALS to a service-account JSON file, or FIREBASE_SERVICE_ACCOUNT_JSON."
    );
  }

  return JSON.parse(readFileSync(path, "utf8"));
}

async function main() {
  const account = loadServiceAccount();
  const projectId = process.env.FIREBASE_PROJECT_ID || account.project_id;

  if (!projectId) throw new Error("Could not determine the Firebase project ID.");

  const env = {
    FIREBASE_PROJECT_ID: projectId,
    FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify(account),
  };

  const accessToken = await getGoogleAccessToken(env);
  const db = new FirestoreRest({ projectId, accessToken });

  const existingProducts = await db.listCollection("products");
  const existingById = new Map(existingProducts.map((product) => [product.id, product]));
  const keepIds = new Set(PRODUCTS.map((product) => product.id));
  const deleteIds = new Set();

  // The old catalogue created one product per sample image. Read those legacy
  // edition documents so their sales counts survive consolidation.
  const legacySales = new Map();
  for (const group of MAGAZINE_GROUPS) {
    const newId = `${group.slug}-magazine`;
    let sales = 0;
    for (const product of existingProducts) {
      if (product.id.startsWith(`${group.slug}-magazine-edition-`)) {
        sales += Number.isInteger(product.salesCount) ? product.salesCount : 0;
        deleteIds.add(product.id);
      }
    }
    legacySales.set(newId, sales);
  }

  for (const product of PRODUCTS) {
    const madeToOrder = product.madeToOrder === true;
    const data = {
      name: product.name,
      pricePaise: Math.round(product.price * 100),
      category: product.category || "",
      subCategory: product.subCategory || "",
      subSlug: product.subSlug || "",
      addedAt: product.addedAt || "",
      soldOut: Boolean(product.soldOut),
      madeToOrder,
      art: product.art || "art",
      palette: Array.isArray(product.palette) ? product.palette : [],
      active: true,
    };

    // Made-to-order products have no stock field at all: the Worker skips the
    // stock check/decrement and the 15-minute hold for them.
    if (!madeToOrder) {
      data.stock = Number.isInteger(product.stock) && product.stock >= 0 ? product.stock : 0;
    }

    if (product.description) data.description = product.description;

    const images = Array.isArray(product.images)
      ? product.images.filter((image) => typeof image === "string" && image.length > 0)
      : product.image
        ? [product.image]
        : [];
    if (images.length) {
      data.image = images[0];
      data.images = images;
      for (const image of images) {
        if (!existsSync(new URL(`../../${image}`, import.meta.url))) {
          console.warn(`Missing image for ${product.id}: ${image}`);
        }
      }
    }

    // Never reset best-seller counts just because the catalogue was re-seeded:
    // keep the larger of what is already in Firestore, the seed value, and the
    // sales carried over from the legacy per-edition magazine products.
    const existing = existingById.get(product.id);
    const existingSales = Number.isInteger(existing?.salesCount) ? existing.salesCount : 0;
    const seedSales = Number.isInteger(product.salesCount) ? product.salesCount : 0;
    const carriedSales = legacySales.get(product.id) || 0;
    data.salesCount = Math.max(existingSales, seedSales, carriedSales);

    await db.setDocument(`products/${product.id}`, data);
    console.log(
      madeToOrder
        ? `Seeded products/${product.id} (made to order, ${images.length} gallery images)`
        : `Seeded products/${product.id} (stock ${data.stock})`
    );
  }

  // The shop's built-in catalogue is the four magazines. Preserve products the
  // admin dashboard created, and remove only legacy/demo documents.
  let preservedAdminProducts = 0;
  for (const product of existingProducts) {
    if (product.source === "admin") {
      preservedAdminProducts += 1;
      console.log(`Preserved admin product products/${product.id}`);
      continue;
    }
    if (!keepIds.has(product.id)) deleteIds.add(product.id);
  }

  let removed = 0;
  for (const id of deleteIds) {
    if (keepIds.has(id)) continue;
    await db.deleteDocument(`products/${id}`);
    removed += 1;
    console.log(`Removed products/${id}`);
  }

  console.log(`Done: ${PRODUCTS.length} current products in Firestore (${projectId}).`);
  console.log(`Removed ${removed} legacy/demo product document${removed === 1 ? "" : "s"}.`);
  if (preservedAdminProducts) {
    console.log(`Preserved ${preservedAdminProducts} admin-created product${preservedAdminProducts === 1 ? "" : "s"}.`);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
