import { useMemo } from "react";
import { PanelRightClose } from "lucide-react";
import Hint from "@/components/app/Hint";
import { Panel } from "@/components/app/Panel";
import { useDepth } from "@/hooks/useOrbit";
import { formatPrice } from "@/lib/format";

// Sits beside a chart of varying height, so it draws more levels than any
// screen needs and lets the panel clip the far ones.
const ROWS = 14;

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
      className="relative grid w-full grid-cols-[1.25fr_1fr_1fr] gap-1 px-4 py-[3px] text-right text-[11px] transition-colors hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none"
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

export default function OrderBook({ symbol, onPickPrice, onCollapse, className = "" }) {
  const depth = useDepth(symbol);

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
      // Said up in the header, not only the footnote: this is Binance's book,
      // not Orbit's, and that should be clear before a single row is read.
      action={
        <div className="flex items-center gap-1.5">
          {depth.data?.source && (
            <span
              title={`Live order book from ${depth.data.source}`}
              className="rounded-full bg-foreground/8 px-2.5 py-1 text-[10px] font-semibold tracking-wide text-muted-foreground"
            >
              {depth.data.source}
            </span>
          )}
          {onCollapse && (
            <Hint label="Hide order book">
              <button
                type="button"
                onClick={onCollapse}
                aria-label="Hide order book"
                className="grid size-7 place-content-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none"
              >
                <PanelRightClose className="size-4" strokeWidth={2} />
              </button>
            </Hint>
          )}
        </div>
      }
      bodyClassName="relative min-h-[30rem] flex-1 p-0"
      className={`flex flex-col ${className}`}
    >
      {!book ? (
        <p className="px-4 py-10 text-center text-sm text-muted-foreground">
          {depth.isError ? "Couldn't load the order book." : "Loading the order book…"}
        </p>
      ) : (
        // Absolutely filled, so the ladder takes the height the chart gives the
        // row instead of stretching it: asks pile up from the spread upward,
        // bids hang down from it, and whatever does not fit is clipped.
        <div className="absolute inset-0 flex flex-col">
          <div className="grid grid-cols-[1.25fr_1fr_1fr] gap-1 px-4 pt-3 pb-1.5 text-right text-[10px] tracking-[0.12em] text-faint uppercase">
            <span className="text-left">Price</span>
            <span>Size</span>
            <span>Total</span>
          </div>

          <div className="flex min-h-0 flex-1 flex-col justify-end overflow-hidden">
            <Side rows={[...visibleAsks].reverse()} tone="ask" max={book.max} onPick={onPickPrice} />
          </div>

          <div className="flex items-center justify-between border-y border-line px-4 py-1.5 text-[11px]">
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

          <div className="min-h-0 flex-1 overflow-hidden">
            <Side rows={visibleBids} tone="bid" max={book.max} onPick={onPickPrice} />
          </div>

          {/* Buy vs sell pressure across the visible book. */}
          <div className="border-t border-line px-4 py-3">
            <div className="flex justify-between text-[11px]">
              <span className="tabular text-gain">Bids {book.bidShare.toFixed(0)}%</span>
              <span className="tabular text-loss">{(100 - book.bidShare).toFixed(0)}% Asks</span>
            </div>
            <div className="mt-1.5 flex h-1.5 overflow-hidden rounded-full bg-loss/40">
              <div className="bg-gain" style={{ width: `${book.bidShare}%` }} />
            </div>
            <p className="mt-2 text-[10px] text-faint">
              Live {depth.data.source} order book — other traders' orders, not Orbit's.
            </p>
          </div>
        </div>
      )}
    </Panel>
  );
}
