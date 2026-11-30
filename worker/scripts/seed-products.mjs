import { existsSync, readFileSync } from "node:fs";
import { PRODUCTS } from "../../js/products.js";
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
    if (product.image) {
      data.image = product.image;
      if (!existsSync(new URL(`../../${product.image}`, import.meta.url))) {
        console.warn(`Missing image for ${product.id}: ${product.image}`);
      }
    }

    // Never reset best-seller counts just because the catalogue was re-seeded:
    // keep the larger of what is already in Firestore and the seed value.
    const existing = await db.getDocument(`products/${product.id}`).catch(() => null);
    const existingSales = Number.isInteger(existing?.salesCount) ? existing.salesCount : 0;
    const seedSales = Number.isInteger(product.salesCount) ? product.salesCount : 0;
    data.salesCount = Math.max(existingSales, seedSales);

    await db.setDocument(`products/${product.id}`, data);
    console.log(
      madeToOrder
        ? `Seeded products/${product.id} (made to order)`
        : `Seeded products/${product.id} (stock ${data.stock})`
    );
  }

  console.log(`Done: ${PRODUCTS.length} products in Firestore (${projectId}).`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
