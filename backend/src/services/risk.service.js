const { Prisma } = require("@prisma/client");
const prisma = require("../lib/prisma");
const env = require("../config/env");
const market = require("./marketData.service");
const { equityOf, shortNotionalOf, MAINTENANCE } = require("./tradingMath");

const D = Prisma.Decimal;

/**
 * The account's risk picture, derived — like everything price-dependent — from
 * the live cache at request time, never stored.
 *
 * Orbit carries no leverage (1x): a long is paid for in full, so it can lose
 * value but can never be force-closed — its cash was already spent and the
 * balance cannot go negative. Only shorts carry liquidation risk, and that risk
 * is held against the whole account: every short is closed at once when equity
 * falls below the maintenance fraction of the combined short exposure.
 *
 * So the numbers worth surfacing are: how close the account is to that forced
 * close (margin ratio, distance to liquidation), how the exposure is split and
 * concentrated, and — for each short — the price it would be liquidated at if it
 * alone moved. With a single short that price is exact; with several it holds
 * the others still, so it is marked approximate on the client.
 */

// A position worth this slice of gross exposure or more reads as concentrated.
const CONCENTRATION_PCT = 40;
// Margin ratio below this is "at risk" (matches the portfolio's own flag).
const AT_RISK_RATIO = 1.5;

function getRisk(userId) {
  return prisma.wallet
    .findUnique({ where: { userId } })
    .then(async (wallet) => {
      const positions = await prisma.portfolio.findMany({
        where: { userId },
        orderBy: { symbol: "asc" },
      });

      const prices = market.snapshot();
      const cash = new D(wallet?.balance ?? 0);
      const m = MAINTENANCE;

      // Priced rows, with the fields the margin helpers expect alongside the
      // display figures.
      const rows = positions.map((position) => {
        const price = new D(prices[position.symbol]?.price ?? position.averagePrice);
        const quantity = new D(position.quantity);
        const average = new D(position.averagePrice);
        const value = quantity.mul(price); // signed: negative for a short
        const notional = value.abs();
        const cost = quantity.mul(average).abs();
        const pnl = value.minus(quantity.mul(average));
        return {
          symbol: position.symbol,
          isShort: quantity.isNegative(),
          quantity,
          average,
          price,
          value,
          notional,
          cost,
          pnl,
        };
      });

      const marked = positions.map((position) => ({
        quantity: position.quantity,
        averagePrice: position.averagePrice,
        price: prices[position.symbol]?.price ?? position.averagePrice,
      }));

      const equity = equityOf({ cash, positions: marked });
      const shortNotional = shortNotionalOf(marked);
      const longValue = rows
        .filter((row) => !row.isShort)
        .reduce((sum, row) => sum.plus(row.value), new D(0));
      const grossExposure = rows.reduce((sum, row) => sum.plus(row.notional), new D(0));
      const netExposure = longValue.minus(shortNotional);
      const baseline = new D(env.startingCash);

      const marginRatio = shortNotional.isZero()
        ? null
        : equity.div(shortNotional.mul(m));

      // The uniform % rise across all shorted symbols that would bring the
      // account to the maintenance line: x = (equity − m·N) / (N·(1+m)).
      const distanceToLiquidationPct = shortNotional.isZero()
        ? null
        : equity.minus(shortNotional.mul(m)).div(shortNotional.mul(m.plus(1))).mul(100);

      const holdings = rows.map((row) => {
        const concentrationPct = grossExposure.isZero()
          ? new D(0)
          : row.notional.div(grossExposure).mul(100);

        // The price this short would be liquidated at if it alone moved, holding
        // every other position at its current price:
        //   p_liq = (E0 − m·N_rest) / (|q|·(1+m))
        //   E0    = equity_without_this_short + |q|·avg   (= equity + |q|·price, since
        //           this short currently contributes |q|·(avg − price) to equity)
        //   N_rest = shortNotional − |q|·price
        let liquidationPrice = null;
        let liqDistancePct = null;
        if (row.isShort) {
          const absQty = row.quantity.abs();
          const e0 = equity.plus(absQty.mul(row.price));
          const nRest = shortNotional.minus(row.notional);
          const denom = absQty.mul(m.plus(1));
          if (!denom.isZero()) {
            const liq = e0.minus(nRest.mul(m)).div(denom);
            if (liq.gt(0)) {
              liquidationPrice = liq;
              liqDistancePct = liq.minus(row.price).div(row.price).mul(100);
            }
          }
        }

        const risk = ratePositionRisk({ concentrationPct, liqDistancePct });

        return {
          symbol: row.symbol,
          side: row.isShort ? "SHORT" : "LONG",
          quantity: row.quantity.toString(),
          averagePrice: row.average.toFixed(8),
          marketPrice: row.price.toFixed(8),
          notional: row.notional.toFixed(2),
          concentrationPct: concentrationPct.toFixed(2),
          unrealizedPnl: row.pnl.toFixed(2),
          unrealizedPnlPct: row.cost.isZero() ? "0.00" : row.pnl.div(row.cost).mul(100).toFixed(2),
          liquidationPrice: liquidationPrice ? liquidationPrice.toFixed(8) : null,
          liqDistancePct: liqDistancePct ? liqDistancePct.toFixed(2) : null,
          risk,
        };
      });

      const concentrated = holdings.some(
        (holding) => Number(holding.concentrationPct) >= CONCENTRATION_PCT,
      );
      const nearLiquidation = marginRatio ? marginRatio.lt(AT_RISK_RATIO) : false;
      // Little short headroom left: exposure has eaten most of the equity it may
      // run against (no-leverage cap is exposure ≤ equity).
      const highExposure = !shortNotional.isZero() && shortNotional.gt(equity.mul("0.8"));

      return {
        cash: cash.toFixed(2),
        equity: equity.toFixed(2),
        startingCash: baseline.toFixed(2),
        totalReturnPct: equity.minus(baseline).div(baseline).mul(100).toFixed(2),
        longValue: longValue.toFixed(2),
        shortNotional: shortNotional.toFixed(2),
        grossExposure: grossExposure.toFixed(2),
        netExposure: netExposure.toFixed(2),
        // Headroom before another short is refused (equity − exposure).
        shortCapacity: equity.minus(shortNotional).toFixed(2),
        marginRatio: marginRatio ? marginRatio.toFixed(2) : null,
        atRisk: marginRatio ? marginRatio.lt(AT_RISK_RATIO) : false,
        distanceToLiquidationPct: distanceToLiquidationPct
          ? distanceToLiquidationPct.toFixed(2)
          : null,
        maintenancePct: m.mul(100).toFixed(0),
        concentrationThreshold: CONCENTRATION_PCT,
        warnings: { concentration: concentrated, nearLiquidation, highExposure },
        holdings,
      };
    });
}

/** A coarse per-position flag: how loud this row should read on the dashboard. */
function ratePositionRisk({ concentrationPct, liqDistancePct }) {
  const concentration = Number(concentrationPct);
  const distance = liqDistancePct == null ? null : Number(liqDistancePct);

  if ((distance != null && distance < 15) || concentration >= 50) return "high";
  if ((distance != null && distance < 30) || concentration >= CONCENTRATION_PCT) return "medium";
  return "low";
}

module.exports = { getRisk };
