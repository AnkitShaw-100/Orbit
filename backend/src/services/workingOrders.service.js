const prisma = require("../lib/prisma");
const ApiError = require("../utils/ApiError");
const market = require("./marketData.service");
const orders = require("./order.service");
const { D, assertQuantity } = require("./tradingMath");

/**
 * The working-order engine: standing instructions that haven't filled yet.
 *
 * A working order is placed, parked ACTIVE, and watched against the live price.
 * The watch is tick-driven: the feed already pushes every price change to its
 * listeners, so instead of re-reading the database on a timer we keep the open
 * orders in memory, grouped by symbol, and check them on each tick. A tick that
 * moves a symbol nobody has an order on costs a single map lookup and nothing
 * more — so a fill fires the instant the market reaches it, not up to a few
 * seconds later.
 *
 * A slow reconcile timer backs the cache up. It reloads the open orders from the
 * database, returns any left mid-fill by a crash, and re-checks everything
 * against the latest snapshot. That is the safety net for a missed tick, for an
 * order placed on another server instance (whose cache this one never saw), and
 * for an order that was already past its trigger the moment it was placed.
 *
 * When a trigger condition is met the order fills as an ordinary market order
 * through `order.service.placeOrder`, which writes the `Order` and its
 * `Transaction` exactly as a manual trade would — so the fills history and the
 * cash ledger never learn how an order was placed.
 *
 * Phase 1 is LIMIT only. Stop-loss, take-profit, OCO and trailing stops are
 * Phase 2 and slot into `shouldTrigger` and the same watch.
 */

// The cache need only be reloaded rarely: it is kept current as orders are
// placed, edited and cancelled, so the reconcile is a backstop, not the path a
// fill normally takes.
const RECONCILE_MS = 15000;

// symbol -> Map<id, order>. Only ACTIVE orders live here.
let cache = new Map();
// Ids whose fill is in flight on this instance, so a burst of ticks can't queue
// the same fill twice. The atomic claim below is the real guard against a
// double fill; this just saves the redundant attempt.
const firing = new Set();

let unsubscribe = null;
let reconcileTimer = null;
let reconciling = false;
let started = false;

/**
 * Whether the market has reached this order's trigger. Pure and side-effect
 * free, so it is tested directly against exact decimal strings.
 *
 * A LIMIT entry and a TAKE_PROFIT exit both fill on a favourable move — a BUY at
 * or below its price, a SELL at or above. A STOP exit is the mirror: it fills on
 * an adverse move, a BUY at or above and a SELL at or below, which is how a
 * stop-loss caps a loss. (Exit side runs opposite the position: a long is closed
 * by selling, a short by buying.)
 */
function shouldTrigger(order, price) {
  const trigger = new D(order.triggerPrice);
  const market_ = new D(price);

  switch (order.type) {
    case "LIMIT":
    case "TAKE_PROFIT":
      return order.side === "BUY" ? market_.lte(trigger) : market_.gte(trigger);
    case "STOP":
      return order.side === "BUY" ? market_.gte(trigger) : market_.lte(trigger);
    default:
      return false;
  }
}

/** Open orders for a user, newest first. Only ACTIVE ones are "open". */
function listWorkingOrders(userId, { symbol } = {}) {
  return prisma.workingOrder.findMany({
    where: { userId, status: "ACTIVE", ...(symbol ? { symbol } : {}) },
    orderBy: { createdAt: "desc" },
  });
}

// --- in-memory cache --------------------------------------------------------

function cacheAdd(order) {
  if (!order || order.status !== "ACTIVE") return;
  let bySymbol = cache.get(order.symbol);
  if (!bySymbol) {
    bySymbol = new Map();
    cache.set(order.symbol, bySymbol);
  }
  bySymbol.set(order.id, order);
}

function cacheRemove(symbol, id) {
  const bySymbol = cache.get(symbol);
  if (!bySymbol) return;
  bySymbol.delete(id);
  if (bySymbol.size === 0) cache.delete(symbol);
}

/**
 * Rebuilds the cache from the database. Orders mid-fill on this instance are
 * skipped so a reload can't reinstate one the fill is about to clear.
 */
async function loadCache() {
  const active = await prisma.workingOrder.findMany({ where: { status: "ACTIVE" } });
  const next = new Map();
  for (const order of active) {
    if (firing.has(order.id)) continue;
    let bySymbol = next.get(order.symbol);
    if (!bySymbol) {
      bySymbol = new Map();
      next.set(order.symbol, bySymbol);
    }
    bySymbol.set(order.id, order);
  }
  cache = next;
}

/**
 * Places a working order. The cash and margin it will need are not reserved or
 * checked here — they are enforced at the moment it fills, against the balance
 * as it stands then, because the balance can move freely while the order waits.
 */
const TYPES = new Set(["LIMIT", "STOP", "TAKE_PROFIT"]);

function optionalPrice(value, label) {
  if (value == null || value === "") return null;
  const price = new D(value);
  if (!price.isFinite() || price.lte(0)) {
    throw ApiError.badRequest(`Enter ${label} greater than zero`);
  }
  return price;
}

async function placeWorkingOrder({
  userId,
  symbol,
  side,
  quantity,
  triggerPrice,
  type = "LIMIT",
  reduceOnly = false,
  // A bracket on a limit entry: the stop-loss and/or take-profit the engine
  // attaches to the position once this order fills.
  attachStopLoss = null,
  attachTakeProfit = null,
  idempotencyKey = null,
}) {
  if (!TYPES.has(type)) {
    throw ApiError.badRequest(`Unsupported order type: ${type}`);
  }

  const qty = assertQuantity(quantity);

  const trigger = new D(triggerPrice);
  if (!trigger.isFinite() || trigger.lte(0)) {
    throw ApiError.badRequest("Enter a trigger price greater than zero");
  }

  const attachSl = optionalPrice(attachStopLoss, "a stop-loss");
  const attachTp = optionalPrice(attachTakeProfit, "a take-profit");

  // Rejected at placement rather than left to fail silently at fill time.
  if (!market.isSupported(symbol)) {
    throw ApiError.badRequest(`Orbit doesn't list ${symbol}`);
  }

  // A repeat of the same key returns the original order instead of parking a
  // second one, mirroring the orders table.
  if (idempotencyKey) {
    const previous = await prisma.workingOrder.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey } },
    });
    if (previous) {
      cacheAdd(previous);
      return previous;
    }
  }

  const order = await prisma.workingOrder.create({
    data: {
      userId,
      symbol,
      side,
      type,
      quantity: qty,
      triggerPrice: trigger,
      reduceOnly,
      attachStopLoss: attachSl,
      attachTakeProfit: attachTp,
      idempotencyKey,
    },
  });
  cacheAdd(order);
  return order;
}

/**
 * Cancels an open order. The status guard on the UPDATE is the real check: a
 * cancel racing the engine's fill loses cleanly — whichever flips ACTIVE first
 * wins, and the other is told the order is no longer open rather than both
 * appearing to succeed.
 */
async function cancelWorkingOrder(userId, id) {
  const existing = await prisma.workingOrder.findFirst({ where: { id, userId } });
  if (!existing) throw ApiError.notFound("No such order");
  if (existing.status !== "ACTIVE") {
    throw ApiError.conflict("That order is no longer open");
  }

  const { count } = await prisma.workingOrder.updateMany({
    // cancelReason stays null: a null reason is a user cancel, a set reason is
    // the engine's.
    where: { id, userId, status: "ACTIVE" },
    data: { status: "CANCELLED" },
  });
  if (count === 0) throw ApiError.conflict("That order is no longer open");

  cacheRemove(existing.symbol, id);
  return prisma.workingOrder.findUnique({ where: { id } });
}

/**
 * Edits an open order's trigger price and/or quantity in place — no cancel and
 * re-place. Either field may be left out to keep it. The same status guard as a
 * cancel protects it: an order the engine has already claimed (FILLING) or
 * filled can't be edited out from under the fill.
 */
async function editWorkingOrder(userId, id, { triggerPrice, quantity } = {}) {
  const existing = await prisma.workingOrder.findFirst({ where: { id, userId } });
  if (!existing) throw ApiError.notFound("No such order");
  if (existing.status !== "ACTIVE") {
    throw ApiError.conflict("That order is no longer open");
  }

  const data = {};
  if (triggerPrice !== undefined && triggerPrice !== null) {
    const trigger = new D(triggerPrice);
    if (!trigger.isFinite() || trigger.lte(0)) {
      throw ApiError.badRequest("Enter a trigger price greater than zero");
    }
    data.triggerPrice = trigger;
  }
  if (quantity !== undefined && quantity !== null) {
    data.quantity = assertQuantity(quantity);
  }
  if (Object.keys(data).length === 0) {
    throw ApiError.badRequest("Nothing to change");
  }

  const { count } = await prisma.workingOrder.updateMany({
    where: { id, userId, status: "ACTIVE" },
    data,
  });
  if (count === 0) throw ApiError.conflict("That order is no longer open");

  const updated = await prisma.workingOrder.findUnique({ where: { id } });
  // Refresh the cached copy so the next tick checks the new trigger/quantity.
  cacheRemove(existing.symbol, id);
  cacheAdd(updated);
  return updated;
}

/**
 * Parks a filled limit entry's bracket: the stop-loss and/or take-profit it
 * carried, placed as reduce-only exits on the position it just opened, sized to
 * the fill and running opposite the entry. Keyed off the entry's id so a
 * replayed fill never parks them twice. Best effort — the entry has already
 * committed, so a failure to park an exit is logged, not thrown.
 */
async function attachBracket(order) {
  if (order.attachStopLoss == null && order.attachTakeProfit == null) return;

  const exitSide = order.side === "BUY" ? "SELL" : "BUY";
  const quantity = new D(order.quantity).toString();
  const legs = [];
  if (order.attachStopLoss != null)
    legs.push({ type: "STOP", price: order.attachStopLoss, suffix: "sl" });
  if (order.attachTakeProfit != null)
    legs.push({ type: "TAKE_PROFIT", price: order.attachTakeProfit, suffix: "tp" });

  for (const leg of legs) {
    try {
      await placeWorkingOrder({
        userId: order.userId,
        symbol: order.symbol,
        side: exitSide,
        quantity,
        triggerPrice: new D(leg.price).toString(),
        type: leg.type,
        reduceOnly: true,
        idempotencyKey: `wo_${order.id}_${leg.suffix}`,
      });
    } catch (error) {
      console.error(`[working] bracket ${leg.type} for ${order.id} failed:`, error.message);
    }
  }
}

/**
 * Fills one triggered order. Returns the outcome so the caller can decide
 * whether to keep watching it: "retry" means a transient failure that a later
 * tick or reconcile should attempt again.
 *
 * The ACTIVE -> FILLING flip is a single atomic UPDATE, so if two ticks (or two
 * server instances) reach the same order only one claims it; the other's
 * `count` is 0 and it stops. The fill itself carries an idempotency key derived
 * from this order's id, so even a crash between the fill and the status write
 * cannot double-fill: the retried fill replays the original instead of placing
 * a second one.
 */
async function fillTriggered(order) {
  const claim = await prisma.workingOrder.updateMany({
    where: { id: order.id, status: "ACTIVE" },
    data: { status: "FILLING" },
  });
  if (claim.count === 0) return "claimed";

  try {
    // A LIMIT entry and a TAKE_PROFIT exit fill at the price the trader named,
    // never worse — the instant between the market reaching it and the fill
    // costs nothing. A STOP fills at the live market instead: a stop is not a
    // promise of its price, and a loss cap that pretended to fill exactly at the
    // trigger would teach that stops don't slip, when they do.
    const atTrigger = order.type === "LIMIT" || order.type === "TAKE_PROFIT";
    const result = await orders.placeOrder({
      userId: order.userId,
      symbol: order.symbol,
      side: order.side,
      quantity: new D(order.quantity).toString(),
      fillPrice: atTrigger ? new D(order.triggerPrice).toString() : null,
      reduceOnly: order.reduceOnly,
      idempotencyKey: `wo_${order.id}`,
    });

    // A reduce-only exit whose position was already closed (by the user, or by
    // its OCO sibling) has nothing to reduce: placeOrder skips it rather than
    // opening the opposite side, and there is no longer any order to fill.
    if (result.skipped) {
      await prisma.workingOrder.update({
        where: { id: order.id },
        data: { status: "CANCELLED", cancelReason: "Position already closed" },
      });
      console.warn(`[working] ${order.symbol} (${order.id}): position already closed`);
      return "cancelled";
    }

    await prisma.workingOrder.update({
      where: { id: order.id },
      data: { status: "FILLED", filledOrderId: result.order?.id ?? null },
    });
    console.log(`[working] filled ${order.side} ${order.quantity} ${order.symbol} (${order.id})`);
    await attachBracket(order);
    return "filled";
  } catch (error) {
    // A 400 is a business refusal — the account can't clear the cash or margin
    // this needs — so it can never fill as written: cancel it with the reason.
    // Anything else (a reconnecting feed, a database blip) is transient, so
    // return it to ACTIVE and let a later tick try again.
    const permanent = error instanceof ApiError && error.status === 400;
    await prisma.workingOrder.update({
      where: { id: order.id },
      data: permanent
        ? { status: "CANCELLED", cancelReason: error.message }
        : { status: "ACTIVE" },
    });

    if (permanent) {
      console.warn(`[working] cancelled ${order.symbol} (${order.id}): ${error.message}`);
      return "cancelled";
    }
    console.error(`[working] fill retry on ${order.symbol} (${order.id}):`, error.message);
    return "retry";
  }
}

/**
 * Takes one triggered order out of the cache and fills it. Pulling it first
 * means a following tick on the same symbol skips it; a transient failure puts
 * it back so a later tick or reconcile retries.
 */
async function trigger(order) {
  if (firing.has(order.id)) return;
  firing.add(order.id);
  cacheRemove(order.symbol, order.id);
  try {
    const outcome = await fillTriggered(order);
    if (outcome === "retry") cacheAdd(order);
  } finally {
    firing.delete(order.id);
  }
}

/**
 * The tick handler. Does the least possible for a symbol nobody is watching: a
 * single map lookup. Matching orders are collected before any fill starts, so
 * the fill's cache removal can't disturb the loop.
 */
function onTick(tick) {
  if (!tick || !tick.symbol || tick.price == null) return;
  const bySymbol = cache.get(tick.symbol);
  if (!bySymbol || bySymbol.size === 0) return;

  const hits = [];
  for (const order of bySymbol.values()) {
    if (!firing.has(order.id) && shouldTrigger(order, tick.price)) hits.push(order);
  }
  for (const order of hits) trigger(order).catch((e) => console.error("[working] tick fill failed", e));
}

/**
 * A full pass against the latest snapshot. This is the reconcile's safety net
 * and the entry the tests drive directly: it reads the open orders from the
 * database and fills every one the market has already reached, awaiting each so
 * a caller can assert on the result.
 */
async function sweep() {
  // Skip while the feed is down: triggering against a stale price would fill an
  // order the market never actually reached.
  if (!market.isConnected) return;

  const prices = market.snapshot();
  const active = await prisma.workingOrder.findMany({ where: { status: "ACTIVE" } });

  for (const order of active) {
    if (firing.has(order.id)) continue;
    const tick = prices[order.symbol];
    if (tick?.price && shouldTrigger(order, tick.price)) {
      await fillTriggered(order);
    }
  }
}

/**
 * Returns any order left FILLING by a crash back to ACTIVE so it is watched
 * again. Orders mid-fill on this instance are left alone. Safe because the fill
 * is idempotent: a re-fill of one that did commit replays the original rather
 * than placing a second.
 */
async function recoverStuck() {
  const { count } = await prisma.workingOrder.updateMany({
    where: {
      status: "FILLING",
      ...(firing.size ? { id: { notIn: [...firing] } } : {}),
    },
    data: { status: "ACTIVE" },
  });
  if (count) console.warn(`[working] recovered ${count} order(s) stuck mid-fill`);
}

/**
 * The backstop: recover stuck fills, reload the cache from the database (so
 * orders from other instances appear and cleared ones drop), and re-check
 * everything against the latest snapshot in case a tick was missed.
 */
async function reconcile() {
  if (reconciling || !market.isConnected) return;
  reconciling = true;
  try {
    await recoverStuck();
    await loadCache();
    await sweep();
  } catch (error) {
    console.error("[working] reconcile failed", error);
  } finally {
    reconciling = false;
  }
}

function start() {
  if (started) return;
  started = true;

  recoverStuck()
    .then(loadCache)
    .then(sweep)
    .catch((error) => console.error("[working] startup failed", error));

  unsubscribe = market.subscribe(onTick);
  reconcileTimer = setInterval(() => reconcile(), RECONCILE_MS);
  reconcileTimer.unref?.();
  console.log(`[working] tick-driven; reconciling every ${RECONCILE_MS / 1000}s`);
}

function stop() {
  if (unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }
  clearInterval(reconcileTimer);
  reconcileTimer = null;
  started = false;
}

module.exports = {
  placeWorkingOrder,
  listWorkingOrders,
  cancelWorkingOrder,
  editWorkingOrder,
  shouldTrigger,
  sweep,
  start,
  stop,
};
