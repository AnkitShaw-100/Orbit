const test = require("node:test");
const assert = require("node:assert/strict");

const { shouldTrigger } = require("./workingOrders.service");

/**
 * The trigger rule, checked against exact prices.
 *
 * This is the one piece of the working-order engine that is pure — given an
 * order and a price, does it fire? — so it is tested here directly rather than
 * through the database. A limit fills at its price or better: a BUY when the
 * market falls to or below it, a SELL when it rises to or above.
 */

const limit = (side, triggerPrice) => ({ type: "LIMIT", side, triggerPrice });

test("a BUY limit fires when the market reaches or falls below its price", () => {
  assert.equal(shouldTrigger(limit("BUY", "100"), "101"), false, "above: waits");
  assert.equal(shouldTrigger(limit("BUY", "100"), "100"), true, "exactly at: fills");
  assert.equal(shouldTrigger(limit("BUY", "100"), "99.99"), true, "below: fills");
});

test("a SELL limit fires when the market reaches or rises above its price", () => {
  assert.equal(shouldTrigger(limit("SELL", "100"), "99"), false, "below: waits");
  assert.equal(shouldTrigger(limit("SELL", "100"), "100"), true, "exactly at: fills");
  assert.equal(shouldTrigger(limit("SELL", "100"), "100.01"), true, "above: fills");
});

test("the comparison is exact, not floating point", () => {
  // 0.1 + 0.2 is the canonical float trap; as decimals it is exactly 0.3.
  assert.equal(shouldTrigger(limit("BUY", "0.3"), "0.30000000"), true);
  assert.equal(shouldTrigger(limit("SELL", "0.3"), "0.29999999"), false);
});

test("an unknown order type never fires", () => {
  assert.equal(shouldTrigger({ type: "FUTURE_THING", side: "BUY", triggerPrice: "100" }, "1"), false);
});
