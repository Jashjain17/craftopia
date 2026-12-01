import test from "node:test";
import assert from "node:assert/strict";
import {
  computeOrder,
  validateCheckoutBody,
} from "../src/validation.js";
import { makeAddress, makeProduct } from "./helpers.js";

test("computes totals from trusted product prices and ignores client price fields", () => {
  const body = validateCheckoutBody({
    items: [{ id: "ocean-keychain", quantity: 2, price: 1, totalPaise: 1 }],
    address: makeAddress(),
    note: "Gift wrap",
  });

  const totals = computeOrder(body.items, [makeProduct()]);

  assert.equal(totals.items[0].unitPricePaise, 24900);
  assert.equal(totals.items[0].lineTotalPaise, 49800);
  assert.equal(totals.subtotalPaise, 49800);
  assert.equal(totals.shippingPaise, 12000);
  assert.equal(totals.taxPaise, 0);
  assert.equal(totals.totalPaise, 61800);
});

test("applies flat shipping and configurable GST", () => {
  const totals = computeOrder(
    [{ id: "ocean-keychain", quantity: 1 }],
    [makeProduct()],
    { gstPercent: 18 }
  );

  assert.equal(totals.shippingPaise, 12000);
  assert.equal(totals.gstPercent, 18);
  assert.equal(totals.taxPaise, 4482);
  assert.equal(totals.totalPaise, 24900 + 12000 + 4482);
});

test("merges duplicate cart lines and enforces quantity limits", () => {
  const body = validateCheckoutBody({
    items: [
      { id: "ocean-keychain", quantity: 2 },
      { id: "ocean-keychain", quantity: 3 },
    ],
    address: makeAddress(),
  });

  assert.deepEqual(body.items, [{ id: "ocean-keychain", quantity: 5 }]);
});

test("rejects invalid quantities and empty carts", () => {
  assert.throws(
    () =>
      validateCheckoutBody({
        items: [],
        address: makeAddress(),
      }),
    (error) => error.status === 400
  );

  assert.throws(
    () =>
      validateCheckoutBody({
        items: [{ id: "ocean-keychain", quantity: 0 }],
        address: makeAddress(),
      }),
    (error) => error.status === 400
  );
});

test("rejects invalid shipping addresses", () => {
  assert.throws(
    () =>
      validateCheckoutBody({
        items: [{ id: "ocean-keychain", quantity: 1 }],
        address: makeAddress({ pin: "" }),
      }),
    (error) => error.status === 400
  );
});

test("rejects inactive, sold-out, missing, and out-of-stock products", () => {
  const items = [{ id: "ocean-keychain", quantity: 1 }];

  assert.throws(
    () => computeOrder(items, [makeProduct({ active: false })]),
    (error) => error.status === 400
  );
  assert.throws(
    () => computeOrder(items, [makeProduct({ soldOut: true })]),
    (error) => error.status === 400
  );
  assert.throws(
    () => computeOrder(items, []),
    (error) => error.status === 400
  );
  assert.throws(
    () => computeOrder(items, [makeProduct({ stock: 0 })]),
    (error) => error.status === 400
  );
});

test("treats malformed stock as a server data error, not a user error", () => {
  const items = [{ id: "ocean-keychain", quantity: 1 }];

  assert.throws(
    () => computeOrder(items, [makeProduct({ stock: 0.5 })]),
    (error) => error.status === 500 && error.code === "invalid_product"
  );
  assert.throws(
    () => computeOrder(items, [makeProduct({ stock: -1 })]),
    (error) => error.status === 500 && error.code === "invalid_product"
  );
  assert.throws(
    () => computeOrder(items, [makeProduct({ stock: "5" })]),
    (error) => error.status === 500 && error.code === "invalid_product"
  );
});

test("treats a missing stock field as sold out instead of unlimited", () => {
  const { stock, ...withoutStock } = makeProduct();

  assert.throws(
    () => computeOrder([{ id: "ocean-keychain", quantity: 1 }], [withoutStock]),
    (error) => error.status === 400 && error.code === "out_of_stock"
  );
});

test("rejects a quantity larger than available stock", () => {
  assert.throws(
    () => computeOrder([{ id: "ocean-keychain", quantity: 4 }], [makeProduct({ stock: 3 })]),
    (error) => error.status === 400 && error.code === "out_of_stock"
  );
});

test("made-to-order products ignore stock and sold-out flags", () => {
  const totals = computeOrder(
    [{ id: "ocean-keychain", quantity: 3 }],
    [makeProduct({ madeToOrder: true, stock: 0, soldOut: true })]
  );

  assert.equal(totals.items[0].madeToOrder, true);
  assert.equal(totals.items[0].lineTotalPaise, 74700);
  assert.equal(totals.totalPaise, 86700);
});
