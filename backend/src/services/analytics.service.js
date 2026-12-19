const { Prisma } = require("@prisma/client");
const prisma = require("../lib/prisma");
const env = require("../config/env");

const D = Prisma.Decimal;

/**
 * Trading performance, derived from the transaction ledger — no new storage.
 *
 * Every fill writes a transaction; a fill that *closed* part of a position also
 * books `realizedPnl`. So realized performance — wins, losses, the P&L curve —
 * is read straight from that ledger. Unrealized P&L (open positions at market)
 * is a live figure and belongs to /portfolio, not here: this page is the record
 * of what has actually been booked.
 *
 * A "closed trade" here is one realized event. A position closed in parts books
 * several, so these count realized closes, not round-trips — which is the honest
 * thing to show without reconstructing round-trips from the fill history.
 */
async function getAnalytics(userId) {
  const txns = await prisma.transaction.findMany({
    where: { userId },
    orderBy: { createdAt: "asc" },
    include: { order: { select: { side: true, quantity: true, executionPrice: true } } },
  });

  const closes = txns.filter((t) => t.realizedPnl != null);

  let wins = 0;
  let losses = 0;
  let grossWin = new D(0);
  let grossLoss = new D(0); // kept as a positive magnitude
  let best = null;
  let worst = null;
  const bySymbol = new Map();

  for (const t of closes) {
    const pnl = new D(t.realizedPnl);
    if (pnl.gt(0)) {
      wins += 1;
      grossWin = grossWin.plus(pnl);
    } else if (pnl.lt(0)) {
      losses += 1;
      grossLoss = grossLoss.plus(pnl.abs());
    }
    if (best === null || pnl.gt(best.pnl)) best = { pnl, symbol: t.symbol, at: t.createdAt };
    if (worst === null || pnl.lt(worst.pnl)) worst = { pnl, symbol: t.symbol, at: t.createdAt };

    const s = bySymbol.get(t.symbol) ?? { realized: new D(0), trades: 0, wins: 0 };
    s.realized = s.realized.plus(pnl);
    s.trades += 1;
    if (pnl.gt(0)) s.wins += 1;
    bySymbol.set(t.symbol, s);
  }

  const decided = wins + losses;
  const winRate = decided ? ((wins / decided) * 100).toFixed(1) : null;
  const avgWin = wins ? grossWin.div(wins) : new D(0);
  const avgLoss = losses ? grossLoss.div(losses) : new D(0);
  const profitFactor = grossLoss.isZero()
    ? grossWin.gt(0)
      ? "∞"
      : null
    : grossWin.div(grossLoss).toFixed(2);

  // The curve: cumulative realized P&L, and the cash balance, after each fill.
  let cum = new D(0);
  const curve = txns.map((t) => {
    if (t.realizedPnl != null) cum = cum.plus(t.realizedPnl);
    return {
      at: t.createdAt,
      cumRealized: cum.toFixed(2),
      balance: t.balanceAfter != null ? new D(t.balanceAfter).toFixed(2) : null,
    };
  });

  const symbols = [...bySymbol.entries()]
    .map(([symbol, v]) => ({
      symbol,
      realizedPnl: v.realized.toFixed(2),
      trades: v.trades,
      winRate: v.trades ? ((v.wins / v.trades) * 100).toFixed(1) : "0.0",
    }))
    .sort((a, b) => Number(b.realizedPnl) - Number(a.realizedPnl));

  return {
    totalFills: txns.length,
    closedTrades: closes.length,
    wins,
    losses,
    winRate,
    totalRealizedPnl: grossWin.minus(grossLoss).toFixed(2),
    grossProfit: grossWin.toFixed(2),
    grossLoss: grossLoss.toFixed(2),
    avgWin: avgWin.toFixed(2),
    avgLoss: avgLoss.toFixed(2), // positive magnitude; the client shows it as a loss
    profitFactor,
    bestTrade: best ? { symbol: best.symbol, pnl: best.pnl.toFixed(2), at: best.at } : null,
    worstTrade: worst ? { symbol: worst.symbol, pnl: worst.pnl.toFixed(2), at: worst.at } : null,
    startingCash: new D(env.startingCash).toFixed(2),
    curve,
    bySymbol: symbols,
  };
}

module.exports = { getAnalytics };
