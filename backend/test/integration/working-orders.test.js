const test = require("node:test");
const assert = require("node:assert/strict");

const { startDatabase, loadEngine, seedAccount } = require("./harness");

/**
 * The working-order engine, against a real database.
 *
 * The parts worth proving here are the ones that only exist once rows and a
 * price feed are involved: that a parked order touches nothing until it fires,
 * that firing runs a real fill through the ordinary engine (wallet, position,
 * order and transaction all move), that a cancel keeps it from ever firing, and
 * that a trigger the account can't afford is refused rather than overdrawing it.
 *
 * The market is a live map the test mutates, so "the price fell to the limit" is
 * a real event the sweep reacts to rather than a value baked in at construction.
 */

const prices = { BTCUSDT: 100, ETHUSDT: 100 };

let db;
let orders;
let workingOrders;
let prisma;

test.before(async () => {
  db = await startDatabase();
  ({ orders, workingOrders, prisma } = loadEngine({ prices }));
});

test.after(async () => {
  await prisma?.$disconnect();
  await db?.stop();
});

test("a placed limit order is parked ACTIVE and touches nothing", async () => {
  const userId = await seedAccount(prisma, { balance: "100000" });

  const order = await workingOrders.placeWorkingOrder({
    userId,
    symbol: "BTCUSDT",
    side: "BUY",
    quantity: "5",
    triggerPrice: "90", // market is 100, so this waits
  });

  assert.equal(order.status, "ACTIVE");

  const wallet = await prisma.wallet.findUnique({ where: { userId } });
  assert.equal(wallet.balance.toFixed(2), "100000.00", "no cash moved");
  assert.equal(await prisma.portfolio.count({ where: { userId } }), 0, "no position opened");
  assert.equal(await prisma.order.count({ where: { userId } }), 0, "no fill recorded");

  const open = await workingOrders.listWorkingOrders(userId);
  assert.equal(open.length, 1);
});

test("a BUY limit fills through the real engine once the price falls to it", async () => {
  const userId = await seedAccount(prisma, { balance: "100000" });
  prices.ETHUSDT = 100;

  const order = await workingOrders.placeWorkingOrder({
    userId,
    symbol: "ETHUSDT",
    side: "BUY",
    quantity: "5",
    triggerPrice: "95",
  });

  // Above the limit: a sweep leaves it alone.
  await workingOrders.sweep();
  let current = await prisma.workingOrder.findUnique({ where: { id: order.id } });
  assert.equal(current.status, "ACTIVE", "not yet reached");

  // The market falls to the limit.
  prices.ETHUSDT = 95;
  await workingOrders.sweep();

  current = await prisma.workingOrder.findUnique({ where: { id: order.id } });
  assert.equal(current.status, "FILLED");
  assert.ok(current.filledOrderId, "links to the fill it became");

  const fill = await prisma.order.findUnique({ where: { id: current.filledOrderId } });
  assert.equal(fill.side, "BUY");
  assert.equal(fill.quantity.toString(), "5");

  const wallet = await prisma.wallet.findUnique({ where: { userId } });
  assert.equal(wallet.balance.toFixed(2), "99525.00", "5 @ 95 = 475 spent");

  const position = await prisma.portfolio.findUnique({
    where: { userId_symbol: { userId, symbol: "ETHUSDT" } },
  });
  assert.equal(position.quantity.toString(), "5");

  const txn = await prisma.transaction.count({ where: { userId } });
  assert.equal(txn, 1, "the fill wrote a transaction like any other");
});

test("a cancelled order never fills, even once its price is reached", async () => {
  const userId = await seedAccount(prisma, { balance: "100000" });

  const order = await workingOrders.placeWorkingOrder({
    userId,
    symbol: "BTCUSDT",
    side: "BUY",
    quantity: "1",
    triggerPrice: "100", // already reachable at market 100
  });

  const cancelled = await workingOrders.cancelWorkingOrder(userId, order.id);
  assert.equal(cancelled.status, "CANCELLED");

  await workingOrders.sweep();

  const current = await prisma.workingOrder.findUnique({ where: { id: order.id } });
  assert.equal(current.status, "CANCELLED", "still cancelled");
  assert.equal(await prisma.order.count({ where: { userId } }), 0, "nothing filled");

  // Cancelling again is refused rather than silently succeeding.
  await assert.rejects(() => workingOrders.cancelWorkingOrder(userId, order.id), /no longer open/);
});

test("the same idempotency key parks one order, not two", async () => {
  const userId = await seedAccount(prisma, { balance: "100000" });

  const first = await workingOrders.placeWorkingOrder({
    userId,
    symbol: "BTCUSDT",
    side: "SELL",
    quantity: "2",
    triggerPrice: "150",
    idempotencyKey: "same-intent-key",
  });
  const second = await workingOrders.placeWorkingOrder({
    userId,
    symbol: "BTCUSDT",
    side: "SELL",
    quantity: "2",
    triggerPrice: "150",
    idempotencyKey: "same-intent-key",
  });

  assert.equal(first.id, second.id, "the replay returns the original");
  const count = await prisma.workingOrder.count({
    where: { userId, idempotencyKey: "same-intent-key" },
  });
  assert.equal(count, 1);
});

test("editing an open order changes its price and quantity in place", async () => {
  const userId = await seedAccount(prisma, { balance: "100000" });

  const order = await workingOrders.placeWorkingOrder({
    userId,
    symbol: "BTCUSDT",
    side: "BUY",
    quantity: "1",
    triggerPrice: "80",
  });

  const edited = await workingOrders.editWorkingOrder(userId, order.id, {
    triggerPrice: "85",
    quantity: "2",
  });

  assert.equal(edited.id, order.id, "same order, not a new one");
  assert.equal(edited.triggerPrice.toString(), "85");
  assert.equal(edited.quantity.toString(), "2");
  assert.equal(edited.status, "ACTIVE");
});

test("a cancelled order can no longer be edited", async () => {
  const userId = await seedAccount(prisma, { balance: "100000" });

  const order = await workingOrders.placeWorkingOrder({
    userId,
    symbol: "BTCUSDT",
    side: "BUY",
    quantity: "1",
    triggerPrice: "80",
  });
  await workingOrders.cancelWorkingOrder(userId, order.id);

  await assert.rejects(
    () => workingOrders.editWorkingOrder(userId, order.id, { triggerPrice: "85" }),
    /no longer open/,
  );
});

// A long to exit, written straight to the portfolio so the reduce-only tests
// start from a position without routing an opening trade through the engine.
async function seedLong(userId, { symbol, quantity, averagePrice }) {
  await prisma.portfolio.create({ data: { userId, symbol, quantity, averagePrice } });
}

test("a take-profit closes a long when the price rises to its target", async () => {
  const userId = await seedAccount(prisma, { balance: "100000" });
  prices.ETHUSDT = 100;
  await seedLong(userId, { symbol: "ETHUSDT", quantity: "5", averagePrice: "100" });

  const order = await workingOrders.placeWorkingOrder({
    userId,
    symbol: "ETHUSDT",
    side: "SELL",
    quantity: "5",
    triggerPrice: "110",
    type: "TAKE_PROFIT",
    reduceOnly: true,
  });

  // Below the target: left alone.
  await workingOrders.sweep();
  let current = await prisma.workingOrder.findUnique({ where: { id: order.id } });
  assert.equal(current.status, "ACTIVE", "target not yet reached");

  // The market rises to the target.
  prices.ETHUSDT = 110;
  await workingOrders.sweep();

  current = await prisma.workingOrder.findUnique({ where: { id: order.id } });
  assert.equal(current.status, "FILLED");

  const fill = await prisma.order.findUnique({ where: { id: current.filledOrderId } });
  assert.equal(fill.side, "SELL");
  assert.equal(fill.executionPrice.toString(), "110", "take-profit fills at its target, not worse");

  const position = await prisma.portfolio.findUnique({
    where: { userId_symbol: { userId, symbol: "ETHUSDT" } },
  });
  assert.equal(position, null, "the long is closed");
});

test("a stop-loss closes a long, filling at the live market rather than its trigger", async () => {
  const userId = await seedAccount(prisma, { balance: "100000" });
  prices.ETHUSDT = 100;
  await seedLong(userId, { symbol: "ETHUSDT", quantity: "4", averagePrice: "100" });

  const order = await workingOrders.placeWorkingOrder({
    userId,
    symbol: "ETHUSDT",
    side: "SELL",
    quantity: "4",
    triggerPrice: "90",
    type: "STOP",
    reduceOnly: true,
  });

  // The market gaps straight through the stop to 85 before the sweep sees it.
  prices.ETHUSDT = 85;
  await workingOrders.sweep();

  const current = await prisma.workingOrder.findUnique({ where: { id: order.id } });
  assert.equal(current.status, "FILLED");

  const fill = await prisma.order.findUnique({ where: { id: current.filledOrderId } });
  assert.equal(fill.side, "SELL");
  assert.equal(fill.executionPrice.toString(), "85", "a stop slips to the live price, not the trigger");

  const position = await prisma.portfolio.findUnique({
    where: { userId_symbol: { userId, symbol: "ETHUSDT" } },
  });
  assert.equal(position, null, "the long is closed");
});

test("a reduce-only exit whose position is already gone is cancelled, not opened in reverse", async () => {
  const userId = await seedAccount(prisma, { balance: "100000" });
  prices.ETHUSDT = 110;
  // No position: the long it was meant to close is already flat.

  const order = await workingOrders.placeWorkingOrder({
    userId,
    symbol: "ETHUSDT",
    side: "SELL",
    quantity: "5",
    triggerPrice: "110", // already reached
    type: "TAKE_PROFIT",
    reduceOnly: true,
  });

  await workingOrders.sweep();

  const current = await prisma.workingOrder.findUnique({ where: { id: order.id } });
  assert.equal(current.status, "CANCELLED");
  assert.match(current.cancelReason, /closed/i, "says the position was already closed");

  assert.equal(await prisma.order.count({ where: { userId } }), 0, "no fill");
  assert.equal(
    await prisma.portfolio.count({ where: { userId } }),
    0,
    "no short opened in the position's place",
  );
});

test("a filled take-profit cancels its waiting stop-loss sibling (OCO)", async () => {
  const userId = await seedAccount(prisma, { balance: "100000" });
  prices.ETHUSDT = 100;
  await seedLong(userId, { symbol: "ETHUSDT", quantity: "5", averagePrice: "100" });

  const sl = await workingOrders.placeWorkingOrder({
    userId, symbol: "ETHUSDT", side: "SELL", quantity: "5",
    triggerPrice: "90", type: "STOP", reduceOnly: true,
  });
  const tp = await workingOrders.placeWorkingOrder({
    userId, symbol: "ETHUSDT", side: "SELL", quantity: "5",
    triggerPrice: "110", type: "TAKE_PROFIT", reduceOnly: true,
  });

  // The target is hit: the take-profit fills and closes the long.
  prices.ETHUSDT = 110;
  await workingOrders.sweep();

  const tpDone = await prisma.workingOrder.findUnique({ where: { id: tp.id } });
  const slDone = await prisma.workingOrder.findUnique({ where: { id: sl.id } });
  assert.equal(tpDone.status, "FILLED", "take-profit filled");
  assert.equal(slDone.status, "CANCELLED", "the stop-loss is cancelled, not left live");
  assert.match(slDone.cancelReason, /closed/i);

  const position = await prisma.portfolio.findUnique({
    where: { userId_symbol: { userId, symbol: "ETHUSDT" } },
  });
  assert.equal(position, null, "the long is closed");
});

test("closing a position by hand cancels its resting stop-loss and take-profit", async () => {
  const userId = await seedAccount(prisma, { balance: "100000" });
  prices.ETHUSDT = 100;
  await seedLong(userId, { symbol: "ETHUSDT", quantity: "6", averagePrice: "100" });

  const sl = await workingOrders.placeWorkingOrder({
    userId, symbol: "ETHUSDT", side: "SELL", quantity: "6",
    triggerPrice: "90", type: "STOP", reduceOnly: true,
  });
  const tp = await workingOrders.placeWorkingOrder({
    userId, symbol: "ETHUSDT", side: "SELL", quantity: "6",
    triggerPrice: "120", type: "TAKE_PROFIT", reduceOnly: true,
  });

  // The trader closes the long themselves — a plain market sell, not an exit.
  await orders.placeOrder({ userId, symbol: "ETHUSDT", side: "SELL", quantity: "6" });

  assert.equal(
    (await prisma.workingOrder.findUnique({ where: { id: sl.id } })).status,
    "CANCELLED",
    "the stop-loss is gone",
  );
  assert.equal(
    (await prisma.workingOrder.findUnique({ where: { id: tp.id } })).status,
    "CANCELLED",
    "the take-profit is gone",
  );
});

test("a bracketed limit entry parks its stop-loss and take-profit when it fills", async () => {
  const userId = await seedAccount(prisma, { balance: "100000" });
  prices.ETHUSDT = 100;

  const entry = await workingOrders.placeWorkingOrder({
    userId, symbol: "ETHUSDT", side: "BUY", quantity: "5",
    triggerPrice: "95", type: "LIMIT",
    attachStopLoss: "90", attachTakeProfit: "110",
  });

  // Above the limit: the entry waits and nothing is bracketed yet.
  await workingOrders.sweep();
  let exits = await prisma.workingOrder.findMany({ where: { userId, reduceOnly: true } });
  assert.equal(exits.length, 0, "no exits before the entry fills");

  // The price falls to the limit: the entry fills and its bracket is parked.
  prices.ETHUSDT = 95;
  await workingOrders.sweep();

  const entryDone = await prisma.workingOrder.findUnique({ where: { id: entry.id } });
  assert.equal(entryDone.status, "FILLED", "the entry filled");

  exits = await prisma.workingOrder.findMany({ where: { userId, reduceOnly: true } });
  assert.equal(exits.length, 2, "a stop-loss and a take-profit are parked");

  const sl = exits.find((order) => order.type === "STOP");
  const tp = exits.find((order) => order.type === "TAKE_PROFIT");
  assert.equal(sl.side, "SELL", "the exits run opposite the long entry");
  assert.equal(sl.triggerPrice.toString(), "90");
  assert.equal(tp.triggerPrice.toString(), "110");
  assert.equal(sl.quantity.toString(), "5", "sized to the fill");
  assert.equal(sl.status, "ACTIVE");
  assert.equal(tp.status, "ACTIVE");
});

test("a trigger the account can't afford is cancelled with a reason, not forced", async () => {
  // Only $100, but the order would cost 5 @ 100 = 500.
  const userId = await seedAccount(prisma, { balance: "100" });

  const order = await workingOrders.placeWorkingOrder({
    userId,
    symbol: "BTCUSDT",
    side: "BUY",
    quantity: "5",
    triggerPrice: "100",
  });

  await workingOrders.sweep();

  const current = await prisma.workingOrder.findUnique({ where: { id: order.id } });
  assert.equal(current.status, "CANCELLED");
  assert.ok(current.cancelReason, "says why it couldn't fill");

  const wallet = await prisma.wallet.findUnique({ where: { userId } });
  assert.equal(wallet.balance.toFixed(2), "100.00", "balance untouched");
  assert.equal(await prisma.portfolio.count({ where: { userId } }), 0, "no position opened");
});
