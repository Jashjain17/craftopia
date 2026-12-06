import test from "node:test";
import assert from "node:assert/strict";
import { adminEmails, isAdmin } from "../src/admin.js";

test("supports both configured admin addresses, case-insensitively", () => {
  const env = {
    ADMIN_EMAILS: "gangwaljash17@gmail.com, craftopia2307@gmail.com",
  };

  assert.deepEqual(adminEmails(env), [
    "gangwaljash17@gmail.com",
    "craftopia2307@gmail.com",
  ]);
  assert.equal(isAdmin({ email: "gangwaljash17@gmail.com" }, env), true);
  assert.equal(isAdmin({ email: "CRAFTOPIA2307@gmail.com" }, env), true);
  assert.equal(isAdmin({ email: "someone-else@example.com" }, env), false);
});
