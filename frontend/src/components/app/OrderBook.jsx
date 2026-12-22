import { useMemo, useState } from "react";
import { Panel } from "@/components/app/Panel";
import { useDepth } from "@/hooks/useOrbit";
import { formatPrice } from "@/lib/format";

// Sits beside the chart, so it has to fit the chart's height: 8 a side.
const ROWS = 8;

/** Sizes span 0.0003 BTC to 4,000,000 SHIB, so the decimals follow the size. */
function formatSize(value) {
  if (value >= 1000) return Math.round(value).toLocaleString("en-US");
  if (value >= 10) return value.toFixed(2);
  if (value >= 1) return value.toFixed(3);
  return value.toFixed(5);
}

/** Running total away from the spread: level n carries everything inside it. */
function withTotals(levels) {
  let running = 0;
  return levels.map((level) => {
    running += level.quantity;
    return { ...level, total: running };
  });
}

/**
 * One side of the book as rows. `align` says which way the depth bar grows
 * from — both sides grow from the right so the two bars read against each
 * other. Clicking a row hands its price to the ticket.
 */
function Side({ rows, tone, max, onPick }) {
  const bar = tone === "ask" ? "bg-loss/15" : "bg-gain/15";
  const text = tone === "ask" ? "text-loss" : "text-gain";

  return rows.map((row) => (
    <button
      key={row.price}
      type="button"
      onClick={() => onPick?.(row.price)}
      aria-label={`Limit order at ${formatPrice(row.price)}`}
      title="Use this price for a limit order"
      className="relative grid w-full grid-cols-3 px-4 py-[3px] text-right text-[11px] transition-colors hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none"
    >
      <span
        aria-hidden
        className={`absolute inset-y-0 right-0 ${bar}`}
        style={{ width: `${(row.total / max) * 100}%` }}
      />
      <span className={`tabular relative text-left ${text}`}>{formatPrice(row.price)}</span>
      <span className="tabular relative text-foreground">{formatSize(row.quantity)}</span>
      <span className="tabular relative text-muted-foreground">{formatSize(row.total)}</span>
    </button>
  ));
}

/**
 * Cumulative depth as a stepped area: bids falling away to the left of the mid
 * price, asks climbing to the right. A wall shows as a cliff, thin liquidity as
 * a shallow slope — the shape is the point, so the axes are left off.
 */
function DepthChart({ bids, asks }) {
  const w = 480;
  const h = 200;

  if (!bids.length || !asks.length) return null;

  const lo = bids[bids.length - 1].price;
  const hi = asks[asks.length - 1].price;
  const maxTotal = Math.max(bids[bids.length - 1].total, asks[asks.length - 1].total);
  const x = (price) => ((price - lo) / (hi - lo || 1)) * w;
  const y = (total) => h - (total / maxTotal) * (h - 8);

  // Walk outward from the spread, holding each level's total until the next.
  const steps = (levels, edge) => {
    const points = [];
    levels.forEach((level, index) => {
      const previous = index ? levels[index - 1].total : 0;
      points.push(`${x(level.price).toFixed(1)},${y(previous).toFixed(1)}`);
      points.push(`${x(level.price).toFixed(1)},${y(level.total).toFixed(1)}`);
    });
    const last = levels[levels.length - 1];
    points.push(`${x(edge).toFixed(1)},${y(last.total).toFixed(1)}`);
    return points;
  };

  const bidSteps = steps(bids, lo);
  const askSteps = steps(asks, hi);
  const bidBase = `${x(lo).toFixed(1)},${h} ${x(bids[0].price).toFixed(1)},${h}`;
  // The polygon must close by walking back along the floor: asks run outward
  // to `hi`, so the floor is traced from `hi` back in to the best ask.
  const askBase = `${x(hi).toFixed(1)},${h} ${x(asks[0].price).toFixed(1)},${h}`;

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      className="h-48 w-full"
      preserveAspectRatio="none"
      role="img"
      aria-label="Cumulative market depth"
    >
      <polygon points={`${bidBase} ${bidSteps.join(" ")}`} fill="var(--color-gain)" fillOpacity="0.18" />
      <polyline
        points={bidSteps.join(" ")}
        fill="none"
        stroke="var(--color-gain)"
        strokeWidth="1.5"
        vectorEffect="non-scaling-stroke"
      />
      <polygon points={`${askBase} ${askSteps.join(" ")}`} fill="var(--color-loss)" fillOpacity="0.18" />
      <polyline
        points={askSteps.join(" ")}
        fill="none"
        stroke="var(--color-loss)"
        strokeWidth="1.5"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

const TABS = [
  { id: "book", label: "Book" },
  { id: "depth", label: "Depth" },
];

export default function OrderBook({ symbol, onPickPrice, className = "" }) {
  const depth = useDepth(symbol);
  const [tab, setTab] = useState("book");

  const book = useMemo(() => {
    if (!depth.data) return null;
    const bids = withTotals(depth.data.bids);
    const asks = withTotals(depth.data.asks);
    if (!bids.length || !asks.length) return null;

    const bestBid = bids[0].price;
    const bestAsk = asks[0].price;
    const bidTotal = bids[bids.length - 1].total;
    const askTotal = asks[asks.length - 1].total;

    return {
      bids,
      asks,
      spread: bestAsk - bestBid,
      spreadPct: ((bestAsk - bestBid) / ((bestAsk + bestBid) / 2)) * 100,
      mid: (bestAsk + bestBid) / 2,
      max: Math.max(bidTotal, askTotal),
      // Share of the visible book sitting on the bid side — above half means
      // more size is waiting to buy than to sell.
      bidShare: (bidTotal / (bidTotal + askTotal)) * 100,
    };
  }, [depth.data]);

  const visibleAsks = book ? book.asks.slice(0, ROWS) : [];
  const visibleBids = book ? book.bids.slice(0, ROWS) : [];

  return (
    <Panel
      title="Order book"
      bodyClassName="flex flex-1 flex-col p-0"
      className={`flex flex-col ${className}`}
      action={
        <div role="radiogroup" aria-label="Order book view" className="flex gap-1">
          {TABS.map((option) => (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={tab === option.id}
              onClick={() => setTab(option.id)}
              className={`rounded-full px-3 py-1 text-[11px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none ${
                tab === option.id
                  ? "bg-brand text-ink"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      }
    >
      {!book ? (
        <p className="px-4 py-10 text-center text-sm text-muted-foreground">
          {depth.isError ? "Couldn't load the order book." : "Loading the order book…"}
        </p>
      ) : (
        <>
          {tab === "book" ? (
            <div className="py-2">
              <div className="grid grid-cols-3 px-4 pb-1.5 text-right text-[10px] tracking-[0.12em] text-faint uppercase">
                <span className="text-left">Price</span>
                <span>Size</span>
                <span>Total</span>
              </div>

              {/* Asks run away from the spread, so reverse them: the best ask
                  sits just above the mid price, the way a ladder reads. */}
              <Side rows={[...visibleAsks].reverse()} tone="ask" max={book.max} onPick={onPickPrice} />

              <div className="my-1 flex items-center justify-between border-y border-line px-4 py-1.5 text-[11px]">
                <span className="tabular font-display text-sm font-bold text-foreground">
                  {formatPrice(book.mid)}
                </span>
                <span
                  className="tabular whitespace-nowrap text-muted-foreground"
                  title={`${book.spreadPct.toFixed(3)}% of the mid price`}
                >
                  Spread {formatPrice(book.spread)}
                </span>
              </div>

              <Side rows={visibleBids} tone="bid" max={book.max} onPick={onPickPrice} />
            </div>
          ) : (
            <div className="px-4 py-4">
              <DepthChart bids={book.bids} asks={book.asks} />
              <div className="mt-2 flex justify-between text-[11px] text-muted-foreground">
                <span className="tabular text-gain">{formatPrice(book.bids[book.bids.length - 1].price)}</span>
                <span className="tabular text-foreground">{formatPrice(book.mid)}</span>
                <span className="tabular text-loss">{formatPrice(book.asks[book.asks.length - 1].price)}</span>
              </div>
            </div>
          )}

          {/* Buy vs sell pressure across the visible book. */}
          <div className="mt-auto border-t border-line px-4 py-3">
            <div className="flex justify-between text-[11px]">
              <span className="tabular text-gain">Bids {book.bidShare.toFixed(0)}%</span>
              <span className="tabular text-loss">{(100 - book.bidShare).toFixed(0)}% Asks</span>
            </div>
            <div className="mt-1.5 flex h-1.5 overflow-hidden rounded-full bg-loss/40">
              <div className="bg-gain" style={{ width: `${book.bidShare}%` }} />
            </div>
            <p className="mt-2 text-[10px] text-faint">
              Live {depth.data.source} market depth — other traders' orders, not Orbit's.
            </p>
          </div>
        </>
      )}
    </Panel>
  );
}
