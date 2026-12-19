const { Router } = require("express");
const { body, param, query } = require("express-validator");

const authenticate = require("../middleware/authenticate");
const validate = require("../middleware/validate");
const {
  readLimiter,
  orderLimiter,
  klineLimiter,
  accountLimiter,
} = require("../middleware/rateLimit");
const asyncHandler = require("../utils/asyncHandler");
const account = require("../services/account.service");
const market = require("../services/marketData.service");
const orders = require("../services/order.service");
const workingOrders = require("../services/workingOrders.service");
const portfolio = require("../services/portfolio.service");
const risk = require("../services/risk.service");
const analytics = require("../services/analytics.service");
const journal = require("../services/journal.service");

const router = Router();

/* ---------------------------------------------------------------- market */
// Public: prices are public data and the landing page reads them signed out.

router.get(
  "/markets",
  readLimiter,
  asyncHandler(async (_req, res) => {
    const snapshot = market.snapshot();
    res.json({
      connected: market.isConnected,
      markets: market.getSymbols().map((symbol) => ({ symbol, ...(snapshot[symbol] ?? {}) })),
    });
  }),
);

router.get(
  "/markets/:symbol/klines",
  klineLimiter,
  param("symbol").isString().trim().toUpperCase(),
  query("interval").optional().isIn(["1m", "5m", "15m", "1h", "4h", "1d", "1w"]),
  query("limit").optional().isInt({ min: 10, max: 750 }).toInt(),
  validate,
  asyncHandler(async (req, res) => {
    const candles = await market.fetchKlines(
      req.params.symbol,
      req.query.interval ?? "1h",
      req.query.limit ?? 120,
    );
    res.json({ symbol: req.params.symbol, candles });
  }),
);

/* ------------------------------------------------------------ protected */
// `authenticate` is attached per route rather than with router.use, so an
// unknown /api path still reaches the not-found handler and returns 404
// instead of a misleading 401.

router.get(
  "/me",
  readLimiter,
  authenticate,
  asyncHandler(async (req, res) => {
    res.json({
      user: {
        id: req.user.id,
        name: req.user.name,
        email: req.user.email,
        createdAt: req.user.createdAt,
      },
      wallet: await portfolio.getWallet(req.user.id),
    });
  }),
);

router.get(
  "/wallet",
  readLimiter,
  authenticate,
  asyncHandler(async (req, res) => {
    res.json(await portfolio.getWallet(req.user.id));
  }),
);

router.get(
  "/portfolio",
  readLimiter,
  authenticate,
  asyncHandler(async (req, res) => {
    res.json(await portfolio.getPortfolio(req.user.id));
  }),
);

router.get(
  "/risk",
  readLimiter,
  authenticate,
  asyncHandler(async (req, res) => {
    res.json(await risk.getRisk(req.user.id));
  }),
);

/* ------------------------------------------------------------ analytics */
// Trading performance, derived from the transaction ledger — read-only.

router.get(
  "/analytics",
  readLimiter,
  authenticate,
  asyncHandler(async (req, res) => {
    res.json(await analytics.getAnalytics(req.user.id));
  }),
);

/* -------------------------------------------------------------- journal */
// The trader's own notes. Free-standing — a note may name a symbol and a fill.

router.get(
  "/journal",
  readLimiter,
  authenticate,
  asyncHandler(async (req, res) => {
    res.json({ entries: await journal.listJournal(req.user.id) });
  }),
);

router.post(
  "/journal",
  accountLimiter,
  authenticate,
  body("note").isString().trim().notEmpty().withMessage("Write a note").isLength({ max: 4000 }),
  body("symbol").optional({ values: "falsy" }).isString().trim().toUpperCase(),
  body("orderId").optional({ values: "falsy" }).isUUID().withMessage("Not a valid order id"),
  body("tags").optional().isArray({ max: 8 }).withMessage("Up to 8 tags"),
  body("tags.*").optional().isString().trim().isLength({ max: 24 }),
  validate,
  asyncHandler(async (req, res) => {
    const entry = await journal.createJournal(req.user.id, {
      note: req.body.note,
      symbol: req.body.symbol ?? null,
      orderId: req.body.orderId ?? null,
      tags: req.body.tags ?? [],
    });
    res.status(201).json({ entry });
  }),
);

router.patch(
  "/journal/:id",
  accountLimiter,
  authenticate,
  param("id").isUUID().withMessage("Not a valid note id"),
  body("note").optional().isString().trim().notEmpty().isLength({ max: 4000 }),
  body("symbol").optional({ values: "falsy" }).isString().trim().toUpperCase(),
  body("tags").optional().isArray({ max: 8 }),
  body("tags.*").optional().isString().trim().isLength({ max: 24 }),
  validate,
  asyncHandler(async (req, res) => {
    const entry = await journal.updateJournal(req.user.id, req.params.id, {
      note: req.body.note,
      symbol: req.body.symbol,
      tags: req.body.tags,
    });
    res.json({ entry });
  }),
);

router.delete(
  "/journal/:id",
  accountLimiter,
  authenticate,
  param("id").isUUID().withMessage("Not a valid note id"),
  validate,
  asyncHandler(async (req, res) => {
    res.json(await journal.deleteJournal(req.user.id, req.params.id));
  }),
);

router.post(
  "/orders",
  orderLimiter,
  authenticate,
  body("symbol").isString().trim().toUpperCase().notEmpty().withMessage("Choose a market"),
  body("side").isIn(["BUY", "SELL"]).withMessage("Side must be BUY or SELL"),
  body("quantity")
    .isFloat({ gt: 0 })
    .withMessage("Enter a quantity greater than zero"),
  body("idempotencyKey").optional().isString().trim().isLength({ min: 8, max: 128 }),
  validate,
  asyncHandler(async (req, res) => {
    const result = await orders.placeOrder({
      userId: req.user.id,
      symbol: req.body.symbol,
      side: req.body.side,
      quantity: req.body.quantity,
      // Header first, since that is where the convention puts it; the body is
      // accepted too so a client that cannot set headers is not shut out.
      idempotencyKey: req.get("Idempotency-Key") ?? req.body.idempotencyKey ?? null,
    });

    // 200 rather than 201 on a replay: nothing was created this time round.
    res.status(result.replayed ? 200 : 201).json({
      order: result.order,
      realizedPnl: result.transaction?.realizedPnl ?? null,
      balance: result.balance.toFixed(2),
      replayed: Boolean(result.replayed),
    });
  }),
);

router.get(
  "/orders",
  readLimiter,
  authenticate,
  query("limit").optional().isInt({ min: 1, max: 200 }).toInt(),
  query("symbol").optional().isString().trim().toUpperCase(),
  validate,
  asyncHandler(async (req, res) => {
    res.json({ orders: await orders.listOrders(req.user.id, req.query) });
  }),
);

router.get(
  "/transactions",
  readLimiter,
  authenticate,
  query("limit").optional().isInt({ min: 1, max: 200 }).toInt(),
  validate,
  asyncHandler(async (req, res) => {
    res.json({ transactions: await orders.listTransactions(req.user.id, req.query) });
  }),
);

/* ------------------------------------------------------- working orders */
// Standing orders that haven't filled: limit orders in Phase 1. These are kept
// apart from /orders, which stays the record of fills — an open order and a
// filled trade are different things, and trading UIs list them separately.

router.post(
  "/orders/working",
  orderLimiter,
  authenticate,
  body("symbol").isString().trim().toUpperCase().notEmpty().withMessage("Choose a market"),
  body("side").isIn(["BUY", "SELL"]).withMessage("Side must be BUY or SELL"),
  body("type").optional().isIn(["LIMIT", "STOP", "TAKE_PROFIT"]).withMessage("Unsupported order type"),
  body("reduceOnly").optional().isBoolean().withMessage("reduceOnly must be true or false").toBoolean(),
  body("quantity").isFloat({ gt: 0 }).withMessage("Enter a quantity greater than zero"),
  body("triggerPrice").isFloat({ gt: 0 }).withMessage("Enter a trigger price greater than zero"),
  body("attachStopLoss").optional({ values: "falsy" }).isFloat({ gt: 0 }).withMessage("Stop-loss must be greater than zero"),
  body("attachTakeProfit").optional({ values: "falsy" }).isFloat({ gt: 0 }).withMessage("Take-profit must be greater than zero"),
  body("idempotencyKey").optional().isString().trim().isLength({ min: 8, max: 128 }),
  validate,
  asyncHandler(async (req, res) => {
    const order = await workingOrders.placeWorkingOrder({
      userId: req.user.id,
      symbol: req.body.symbol,
      side: req.body.side,
      quantity: req.body.quantity,
      triggerPrice: req.body.triggerPrice,
      type: req.body.type ?? "LIMIT",
      reduceOnly: req.body.reduceOnly ?? false,
      attachStopLoss: req.body.attachStopLoss ?? null,
      attachTakeProfit: req.body.attachTakeProfit ?? null,
      idempotencyKey: req.get("Idempotency-Key") ?? req.body.idempotencyKey ?? null,
    });
    res.status(201).json({ order });
  }),
);

router.get(
  "/orders/working",
  readLimiter,
  authenticate,
  query("symbol").optional().isString().trim().toUpperCase(),
  validate,
  asyncHandler(async (req, res) => {
    res.json({ orders: await workingOrders.listWorkingOrders(req.user.id, req.query) });
  }),
);

router.patch(
  "/orders/working/:id",
  orderLimiter,
  authenticate,
  param("id").isUUID().withMessage("Not a valid order id"),
  body("triggerPrice").optional().isFloat({ gt: 0 }).withMessage("Enter a trigger price greater than zero"),
  body("quantity").optional().isFloat({ gt: 0 }).withMessage("Enter a quantity greater than zero"),
  validate,
  asyncHandler(async (req, res) => {
    const order = await workingOrders.editWorkingOrder(req.user.id, req.params.id, {
      triggerPrice: req.body.triggerPrice,
      quantity: req.body.quantity,
    });
    res.json({ order });
  }),
);

router.delete(
  "/orders/working/:id",
  orderLimiter,
  authenticate,
  param("id").isUUID().withMessage("Not a valid order id"),
  validate,
  asyncHandler(async (req, res) => {
    res.json({ order: await workingOrders.cancelWorkingOrder(req.user.id, req.params.id) });
  }),
);

/* -------------------------------------------------------------- account */
// Both are irreversible, so both are POST/DELETE rather than anything a link
// or a prefetch could trigger, and the interface confirms before calling them.

router.post(
  "/account/reset",
  accountLimiter,
  authenticate,
  asyncHandler(async (req, res) => {
    res.json(await account.resetAccount(req.user.id));
  }),
);

router.delete(
  "/account",
  accountLimiter,
  authenticate,
  asyncHandler(async (req, res) => {
    await account.deleteAccount(req.user.id);
    // Nothing left to describe, and the client signs out on the way out.
    res.status(204).end();
  }),
);

module.exports = router;
