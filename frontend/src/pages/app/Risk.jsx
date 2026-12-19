import { ShieldAlert, ShieldCheck, TriangleAlert, Gauge, Scale, Layers } from "lucide-react";
import CoinCell, { SideBadge } from "@/components/app/CoinCell";
import { Panel, StatCard } from "@/components/app/Panel";
import { Failed, Loading } from "@/components/app/QueryState";
import { useRisk } from "@/hooks/useOrbit";
import { formatPrice, formatUsd, signedUsd } from "@/lib/format";

const QUANTITY = new Intl.NumberFormat("en-US", { maximumFractionDigits: 8 });

/** Written once so the header and the rows cannot drift apart. */
const GRID = "lg:grid-cols-[1.7fr_1fr_1fr_1fr_1fr_6rem]";

const RISK_STYLES = {
  high: "text-loss bg-loss/15 ring-loss/30",
  medium: "text-brand bg-brand/15 ring-brand/30",
  low: "text-muted-foreground bg-foreground/8 ring-foreground/10",
};

function RiskPill({ level }) {
  return (
    <span
      className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ring-1 ring-inset ${RISK_STYLES[level] ?? RISK_STYLES.low}`}
    >
      {level}
    </span>
  );
}

/** The one-line warnings a soft risk view raises, each with its own tone. */
function warningsOf(risk) {
  const out = [];
  if (risk.warnings.nearLiquidation) {
    out.push({
      key: "liq",
      text: `Margin ratio ${risk.marginRatio}× — close to the ${risk.maintenancePct}% maintenance line. A further move against your shorts risks a forced close.`,
    });
  }
  if (risk.warnings.highExposure) {
    out.push({
      key: "exp",
      text: "Short exposure is most of your equity. Orbit allows no leverage, so there's little room to add more.",
    });
  }
  if (risk.warnings.concentration) {
    out.push({
      key: "conc",
      text: `One position is ${risk.concentrationThreshold}%+ of your exposure. Concentration cuts both ways — size it on purpose, not by accident.`,
    });
  }
  return out;
}

export default function Risk() {
  const risk = useRisk();

  if (risk.isPending) return <Loading label="Loading risk" />;
  if (risk.isError) return <Failed onRetry={risk.refetch} />;

  const data = risk.data;
  const holdings = data.holdings ?? [];
  const warnings = warningsOf(data);

  const hasShorts = data.marginRatio != null;
  const marginRatio = Number(data.marginRatio);
  const distance = data.distanceToLiquidationPct != null ? Number(data.distanceToLiquidationPct) : null;

  const longV = Number(data.longValue);
  const shortV = Number(data.shortNotional);
  const gross = Number(data.grossExposure);
  const longPct = gross > 0 ? (longV / gross) * 100 : 0;
  const shortPct = gross > 0 ? (shortV / gross) * 100 : 0;

  return (
    <div className="space-y-5 p-4 sm:p-6">
      {/* Header + the one fact that shapes everything below. */}
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-[-0.03em] text-foreground">
            Risk
          </h1>
          <p className="mt-1 max-w-xl text-sm text-muted-foreground">
            Orbit runs at 1× — no leverage. A long is paid for in full, so it can
            lose value but is never force-closed. Only shorts carry liquidation
            risk, held against the whole account.
          </p>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium ring-1 ring-inset ${
            data.atRisk
              ? "text-loss bg-loss/10 ring-loss/30"
              : "text-gain bg-gain/10 ring-gain/30"
          }`}
        >
          {data.atRisk ? <TriangleAlert className="size-3.5" /> : <ShieldCheck className="size-3.5" />}
          {data.atRisk ? "At risk" : "Healthy"}
        </span>
      </header>

      {/* Soft warnings — flagged, never enforced. */}
      {warnings.length > 0 && (
        <div className="space-y-2">
          {warnings.map((w) => (
            <div
              key={w.key}
              className="flex items-start gap-2.5 rounded-xl border border-loss/30 bg-loss/5 px-4 py-2.5 text-sm text-foreground"
            >
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-loss" />
              <span>{w.text}</span>
            </div>
          ))}
        </div>
      )}

      {/* Account health. */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Account equity"
          value={formatUsd(Number(data.equity))}
          hint={`${signedUsd(Number(data.equity) - Number(data.startingCash))} vs start`}
          tone={Number(data.equity) >= Number(data.startingCash) ? "gain" : "loss"}
          accent="sky"
          icon={Scale}
        />
        <StatCard
          label="Margin ratio"
          value={hasShorts ? `${marginRatio.toFixed(2)}×` : "—"}
          hint={hasShorts ? `1.00× is the ${data.maintenancePct}% line` : "No shorts open"}
          tone={hasShorts ? (data.atRisk ? "loss" : "gain") : "neutral"}
          accent={data.atRisk ? "ember" : "mint"}
          icon={Gauge}
        />
        <StatCard
          label="Distance to liquidation"
          value={distance != null ? `+${distance.toFixed(1)}%` : "—"}
          hint={distance != null ? "shorts can rise this far first" : "No shorts open"}
          tone={distance != null && distance < 25 ? "loss" : "neutral"}
          accent="ember"
          icon={ShieldAlert}
        />
        <StatCard
          label="Short capacity"
          value={formatUsd(Number(data.shortCapacity))}
          hint="room before a short is refused"
          accent="iris"
          icon={Layers}
        />
      </div>

      {/* Exposure split. */}
      <Panel title="Exposure">
        <div className="space-y-4 p-5 sm:p-6">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <ExposureStat label="Gross" value={formatUsd(gross)} />
            <ExposureStat label="Net" value={signedUsd(Number(data.netExposure))} />
            <ExposureStat label="Long" value={formatUsd(longV)} tone="text-gain" />
            <ExposureStat label="Short" value={formatUsd(shortV)} tone="text-loss" />
          </div>

          {gross > 0 ? (
            <div>
              <div className="flex h-3 overflow-hidden rounded-full bg-foreground/8">
                <div className="bg-gain" style={{ width: `${longPct}%` }} />
                <div className="bg-loss" style={{ width: `${shortPct}%` }} />
              </div>
              <div className="mt-2 flex justify-between text-[11px] text-faint">
                <span className="text-gain">Long {longPct.toFixed(0)}%</span>
                <span className="text-loss">Short {shortPct.toFixed(0)}%</span>
              </div>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">No open exposure.</p>
          )}
        </div>
      </Panel>

      {/* Per-position risk. */}
      <Panel title="Positions" bodyClassName="p-0">
        {holdings.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-muted-foreground sm:px-6">
            No open positions. Nothing to risk — nothing at risk.
          </p>
        ) : (
          <>
            <div
              className={`hidden gap-4 border-b border-line px-5 py-3 text-xs text-faint sm:px-6 lg:grid ${GRID}`}
            >
              <span>Position</span>
              <span className="text-right">Notional</span>
              <span className="text-right">Concentration</span>
              <span className="text-right">Liq. price</span>
              <span className="text-right">Unrealized</span>
              <span className="text-right">Risk</span>
            </div>
            <ul>
              {holdings.map((h) => {
                const pnl = Number(h.unrealizedPnl);
                const conc = Number(h.concentrationPct);
                return (
                  <li
                    key={h.symbol}
                    className={`grid grid-cols-[1fr_auto] items-center gap-3 border-b border-line px-5 py-3 last:border-b-0 sm:gap-4 sm:px-6 ${GRID}`}
                  >
                    <CoinCell
                      symbol={h.symbol}
                      badge={h.side === "SHORT" && <SideBadge side="SHORT" />}
                      sub={
                        <span className="tabular lg:hidden">
                          {QUANTITY.format(Math.abs(Number(h.quantity)))} @{" "}
                          {formatPrice(Number(h.averagePrice))}
                        </span>
                      }
                    />

                    <span className="tabular hidden text-right text-sm text-foreground lg:block">
                      {formatUsd(Number(h.notional))}
                    </span>

                    <div className="hidden text-right lg:block">
                      <span className="tabular text-sm text-foreground">{conc.toFixed(1)}%</span>
                      <div className="mt-1 ml-auto h-1 w-20 overflow-hidden rounded-full bg-foreground/8">
                        <div
                          className={conc >= data.concentrationThreshold ? "h-full bg-loss" : "h-full bg-brand"}
                          style={{ width: `${Math.min(conc, 100)}%` }}
                        />
                      </div>
                    </div>

                    <span className="tabular hidden text-right text-sm lg:block">
                      {h.liquidationPrice ? (
                        <>
                          <span className="text-foreground">{formatPrice(Number(h.liquidationPrice))}</span>
                          {h.liqDistancePct && (
                            <span className="ml-1 text-[11px] text-faint">
                              +{Number(h.liqDistancePct).toFixed(0)}%
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="text-faint" title="No leverage — a long is never force-closed">
                          —
                        </span>
                      )}
                    </span>

                    <span
                      className={`tabular hidden text-right text-sm font-medium lg:block ${
                        pnl >= 0 ? "text-gain" : "text-loss"
                      }`}
                    >
                      {signedUsd(pnl)}
                    </span>

                    <span className="flex justify-end">
                      <RiskPill level={h.risk} />
                    </span>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </Panel>
    </div>
  );
}

function ExposureStat({ label, value, tone = "text-foreground" }) {
  return (
    <div>
      <p className="font-mono text-[10px] tracking-[0.14em] text-faint uppercase">{label}</p>
      <p className={`tabular mt-1 font-display text-lg font-bold tracking-[-0.02em] ${tone}`}>
        {value}
      </p>
    </div>
  );
}
