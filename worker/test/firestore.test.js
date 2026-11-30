import test from "node:test";
import assert from "node:assert/strict";
import {
  fromFirestoreFields,
  toFirestoreFields,
} from "../src/firestore.js";

test("round-trips Firestore field values", () => {
  const input = {
    name: "Resin keychain",
    pricePaise: 24900,
    active: true,
    soldOut: false,
    note: null,
    palette: ["#fff", "#000"],
    nested: { city: "Bengaluru" },
  };

  const encoded = toFirestoreFields(input);
  const decoded = fromFirestoreFields(encoded);

  assert.deepEqual(decoded, input);
  assert.equal(encoded.pricePaise.integerValue, "24900");
  assert.equal(encoded.active.booleanValue, true);
});
