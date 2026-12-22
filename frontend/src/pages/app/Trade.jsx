import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { PanelRightClose, PanelRightOpen, RotateCcw } from "lucide-react";
import Spinner from "@/components/Spinner";
import CandleChart from "@/components/landing/CandleChart";
import CoinCell, { SideBadge } from "@/components/app/CoinCell";
import PositionActions from "@/components/app/PositionActions";
import MarketSelect from "@/components/app/MarketSelect";
import Hint from "@/components/app/Hint";
import OrderBook from "@/components/app/OrderBook";
import { Panel } from "@/components/app/Panel";
import { LiveDot } from "@/components/app/Toolbar";
import { Loading } from "@/components/app/QueryState";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  useCancelWorkingOrder,
  useEditWorkingOrder,
  useMarkets,
  usePlaceOrder,
  usePlaceWorkingOrder,
  usePortfolio,
  useWorkingOrders,
} from "@/hooks/useOrbit";
import { useOrbitPrices } from "@/hooks/useOrbitPrices";
import { useRetryAfter } from "@/hooks/useRetryAfter";
import { useTheme } from "@/hooks/useTheme";
import { orbit } from "@/lib/api";
import { formatPrice, formatUsd, formatVolume, signedPercent, signedUsd } from "@/lib/format";
import { baseAsset, coinMeta } from "@/lib/markets";
import { markPortfolio } from "@/lib/positions";

// Labelled by candle interval, the way every trading terminal does it — "1H"
// meaning a one-hour candle, not a one-hour window. Each loads 750 bars, so
// there is always substantial history behind the current price.
const RANGES = [
  { label: "1m", interval: "1m", limit: 750 },
  { label: "5m", interval: "5m", limit: 750 },
  { label: "15m", interval: "15m", limit: 750 },
  { label: "1H", interval: "1h", limit: 750 },
  { label: "4H", interval: "4h", limit: 750 },
  { label: "1D", interval: "1d", limit: 750 },
  { label: "1W", interval: "1w", limit: 750 },
];

const tickerOf = baseAsset;

/** The short label an open order wears: a limit entry, or a stop/take-profit exit. */
const typeLabel = (type) =>
  type === "STOP" ? "STOP" : type === "TAKE_PROFIT" ? "TP" : "LIMIT";

// Quick-button presets. The stop is sized as a slice of the account to risk —
// the professional way round: fix the risk, let it set the distance. The target
// is a plain price move, paired to give a 1:1 up to a 1:4 reward on a 1% stop.
const RISK_PCTS = [0.5, 1, 2];
const TP_PCTS = [5, 10, 20];

/** Clean numeric string for a price input, with decimals scaled to its size. */
function priceString(value, reference) {
  if (!(value > 0)) return "";
  const ref = Number(reference);
  const decimals = ref >= 1000 ? 2 : ref >= 1 ? 4 : ref >= 0.01 ? 6 : 8;
  return String(Number(value.toFixed(decimals)));
}

/**
 * A level `pct` percent away from a reference price. `favourable` is the
 * direction a win runs: a take-profit on a long is above the reference.
 */
function levelAtPct(reference, pct, favourable) {
  const ref = Number(reference);
  if (!(ref > 0)) return "";
  return priceString(ref * (1 + (favourable ? pct : -pct) / 100), ref);
}

/**
 * A stop price placed so that, if it is hit, the loss equals `riskPct` of the
 * account balance. Distance = (balance × risk%) ÷ position size, taken off the
 * reference on the losing side — below for a long, above for a short. Needs a
 * size and a balance; returns "" if the risk is so wide the stop would be at or
 * below zero.
 */
function stopAtRisk(reference, riskPct, quantity, balance, isLongSide) {
  const ref = Number(reference);
  const qty = Number(quantity);
  const bal = Number(balance);
  if (!(ref > 0) || !(qty > 0) || !(bal > 0)) return "";
  const distance = (bal * riskPct) / 100 / qty;
  return priceString(isLongSide ? ref - distance : ref + distance, ref);
}

const QUANTITY = new Intl.NumberFormat("en-US", { maximumFractionDigits: 8 });

/**
 * One fact in the details panel.
 *
 * Label and value on the same line rather than stacked the way a Cell does it:
 * the ticket column is 300px, and a band of three-abreast cells has nowhere to
 * go at that width. The hint sits under the label so the numbers stay in one
 * right-aligned column and can be scanned down.
 */
function Detail({ label, value, hint, tone = "text-foreground" }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-line py-3 first:pt-0 last:border-b-0 last:pb-0">
      <div className="min-w-0">
        <p className="font-mono text-[11px] tracking-[0.14em] text-faint uppercase">{label}</p>
        {hint && <p className="mt-1 text-xs leading-relaxed text-faint">{hint}</p>}
      </div>
      <p
        className={`tabular shrink-0 font-display text-base font-bold tracking-[-0.03em] ${tone}`}
      >
        {value}
      </p>
    </div>
  );
}

/** Written once so the positions header and its rows cannot drift apart. */
const POSITION_GRID = "lg:grid-cols-[1.6fr_1fr_1fr_1fr_1fr_13rem]";

export default function Trade() {
  const [params, setParams] = useSearchParams();
  const symbol = params.get("symbol") ?? "BTCUSDT";
  const coin = coinMeta(symbol);

  const markets = useMarkets();
  const listed = markets.data?.markets ?? [];
  const { data: prices, status } = useOrbitPrices();

  const query = usePortfolio();
  const placeOrder = usePlaceOrder();
  const placeWorkingOrder = usePlaceWorkingOrder();
  const workingOrders = useWorkingOrders();
  const cancelWorkingOrder = useCancelWorkingOrder();
  const editWorkingOrder = useEditWorkingOrder();

  // Seconds the order limiter is still refusing for, 0 when it isn't. Every
  // path that places an order reads this, so a refusal disables the ticket and
  // the position buttons together rather than only the one that was clicked.
  const cooldown = useRetryAfter(placeOrder.error ?? placeWorkingOrder.error);

  /**
   * The portfolio query polls slowly, so between refetches its P&L was frozen
   * beside a chart ticking in real time. Re-marked against the live feed here,
   * once per tick, so every figure on the page moves together.
   */
  const portfolio = useMemo(
    () => ({ ...query, data: markPortfolio(query.data, prices) }),
    [query, prices],
  );
  // The chart paints its own grid and labels, so it needs the resolved theme
  // rather than the preference — "system" is not a palette.
  const { resolved } = useTheme();

  const [range, setRange] = useState("15m");
  const [side, setSide] = useState("BUY");
  // MARKET fills now at the server's price; LIMIT parks until the market reaches
  // a price you name, then fills in the background.
  const [orderType, setOrderType] = useState("MARKET");
  const [limitPrice, setLimitPrice] = useState("");
  // Optional risk management on the entry: a stop-loss and take-profit placed
  // with the trade. A market entry gets them the moment it fills; a limit entry
  // carries them as a bracket the engine parks when it fills.
  const [ticketSl, setTicketSl] = useState("");
  const [ticketTp, setTicketTp] = useState("");
  const [amount, setAmount] = useState("2500");
  const [candles, setCandles] = useState([]);
  const [candlesFailed, setCandlesFailed] = useState(false);
  // The chart fills resetView with a function that restores the default view,
  // and flips chartZoomed once the user pans or zooms away from it — so the
  // reset control can sit up here beside the timeframe buttons.
  const resetView = useRef(null);
  const [chartZoomed, setChartZoomed] = useState(false);
  // The order book is optional furniture: hiding it hands its column to the
  // chart, and the choice is remembered. Unmounted rather than hidden, so a
  // closed book also stops polling the exchange.
  const [bookOpen, setBookOpen] = useState(() => localStorage.getItem("orbit:book") !== "closed");
  const toggleBook = () =>
    setBookOpen((open) => {
      localStorage.setItem("orbit:book", open ? "closed" : "open");
      return !open;
    });
  const [receipt, setReceipt] = useState(null);
  const [closeArmed, setCloseArmed] = useState(null);
  // Which open order is being edited inline, and its draft price/quantity.
  const [editingId, setEditingId] = useState(null);
  const [editPrice, setEditPrice] = useState("");
  const [editQty, setEditQty] = useState("");

  // The stop-loss / take-profit form, armed for at most one position at a time.
  const [sltpArmed, setSltpArmed] = useState(null);
  const [slPrice, setSlPrice] = useState("");
  const [tpPrice, setTpPrice] = useState("");

  const ticker = prices[coin.symbol];
  const price = ticker?.price;
  const isUp = (ticker?.changePct ?? 0) >= 0;

  // Real candles from the Orbit API, which proxies Binance klines.
  //
  // Refetched on a timer as well as on change: live ticks only ever rewrite
  // the newest bar, so without this the series would never learn that Binance
  // has opened a new candle and the chart would slowly fall behind the clock.
  useEffect(() => {
    let cancelled = false;
    const option = RANGES.find((item) => item.label === range) ?? RANGES[2];

    const load = () =>
      orbit
        .klines(coin.symbol, option.interval, option.limit)
        .then((result) => {
          // Cleared here rather than before the request, so switching symbols
          // doesn't flash the previous chart's error away and back.
          if (!cancelled) {
            setCandles(result.candles);
            setCandlesFailed(false);
          }
        })
        .catch(() => {
          // Say so rather than spinning forever — a permanently "loading"
          // chart is indistinguishable from one that was never built.
          if (!cancelled) {
            setCandles([]);
            setCandlesFailed(true);
          }
        });

    load();
    const timer = setInterval(load, 30000);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [coin.symbol, range]);

  const cash = Number(portfolio.data?.cash ?? 0);
  const shortCapacity = Number(portfolio.data?.shortCapacity ?? 0);
  const held = useMemo(
    () => portfolio.data?.holdings.find((row) => row.symbol === coin.symbol),
    [portfolio.data, coin.symbol],
  );
  // Signed: negative means the position is already short.
  const heldQuantity = Number(held?.quantity ?? 0);
  const longQuantity = Math.max(heldQuantity, 0);

  const spend = Number(amount) || 0;
  const limitPx = Number(limitPrice) || 0;
  // A limit order is sized at the price you set; a market order at the live one.
  const execPrice = orderType === "LIMIT" ? limitPx : price;
  const quantity = execPrice ? spend / execPrice : 0;

  // Selling more than you hold no longer fails — it opens a short for the
  // remainder. What the order actually does depends on the position it meets.
  const opensShort = side === "SELL" ? Math.max(quantity - longQuantity, 0) : 0;
  const newExposure = opensShort * (price ?? 0);

  // What the order actually does to the balance, mirroring tradingMath's
  // cashDelta: covering a short only books its P&L, and opening one moves
  // nothing. Buying coin outright and selling a holding move the full value.
  const shortQuantity = Math.max(-heldQuantity, 0);
  const covered = side === "BUY" ? Math.min(quantity, shortQuantity) : 0;
  const coverPnl =
    covered && held ? (Number(held.averagePrice) - (price ?? 0)) * covered : 0;
  const cashAfter =
    side === "BUY"
      ? cash + coverPnl - (quantity - covered) * (price ?? 0)
      : cash + Math.min(quantity, longQuantity) * (price ?? 0);

  const currentExposure = shortQuantity * (price ?? 0);

  // The same rules the server enforces, mirrored here so the button explains
  // itself instead of the user discovering the limit by being rejected. Buying
  // is refused when it would overdraw the balance, which now includes a cover
  // that loses more than the account has left.
  const overCash = side === "BUY" && cashAfter < 0;
  const overMargin = newExposure > shortCapacity;
  const isPlacing = placeOrder.isPending || placeWorkingOrder.isPending;
  // A limit order needs a trigger price before it can be parked.
  const limitInvalid = orderType === "LIMIT" && limitPx <= 0;

  // Optional SL/TP on the entry, validated against the entry price (the limit, or
  // the live market). A BUY opens a long, so its stop sits below and target
  // above; a SELL is the mirror. A wrong-side level is caught before placing.
  const slNum = Number(ticketSl) || 0;
  const tpNum = Number(ticketTp) || 0;
  const entryRef = execPrice || 0;
  const buying = side === "BUY";
  const ticketSlBad =
    ticketSl !== "" && (!(slNum > 0) || (buying ? slNum >= entryRef : slNum <= entryRef));
  const ticketTpBad =
    ticketTp !== "" && (!(tpNum > 0) || (buying ? tpNum <= entryRef : tpNum >= entryRef));

  // Live distance of each level from the entry, so a typed price reads as the
  // risk and reward it actually is. Only shown once the level is valid.
  const ticketSlPct =
    entryRef > 0 && slNum > 0 && !ticketSlBad ? (Math.abs(entryRef - slNum) / entryRef) * 100 : null;
  const ticketTpPct =
    entryRef > 0 && tpNum > 0 && !ticketTpBad ? (Math.abs(tpNum - entryRef) / entryRef) * 100 : null;
  const ticketRR = ticketSlPct && ticketTpPct ? ticketTpPct / ticketSlPct : null;

  // What the stop actually costs if it is hit: the loss in dollars, and that
  // loss as a share of the balance — the number the risk buttons are set by.
  const ticketSlRisk =
    ticketSlPct != null && quantity > 0 ? quantity * Math.abs(entryRef - slNum) : null;
  const ticketSlRiskPct = ticketSlRisk != null && cash > 0 ? (ticketSlRisk / cash) * 100 : null;
  const canRiskSize = quantity > 0 && cash > 0 && entryRef > 0;

  const orderError = orderType === "LIMIT" ? placeWorkingOrder.error : placeOrder.error;
  const blocked =
    overCash ||
    overMargin ||
    spend <= 0 ||
    !price ||
    limitInvalid ||
    ticketSlBad ||
    ticketTpBad ||
    isPlacing ||
    cooldown > 0;

  const warning = overCash
    ? `That leaves you ${formatUsd(cashAfter)} — you have ${formatUsd(cash)} in cash`
    : overMargin
      ? `${formatUsd(newExposure)} of short exposure — only ${formatUsd(shortCapacity)} of room`
      : null;

  /** Records what actually filled, straight from the server's response. */
  const showReceipt = (filledSide) => (result) =>
    setReceipt({
      side: filledSide,
      symbol: result.order.symbol,
      quantity: Number(result.order.quantity),
      price: Number(result.order.executionPrice),
      realizedPnl: result.realizedPnl == null ? null : Number(result.realizedPnl),
    });

  const submit = () => {
    setReceipt(null);
    const qty = Number(quantity.toFixed(8));
    const hasSl = ticketSl !== "" && slNum > 0;
    const hasTp = ticketTp !== "" && tpNum > 0;

    if (orderType === "LIMIT") {
      // The limit carries its SL/TP as a bracket — the engine parks them as
      // reduce-only exits once the entry fills.
      placeWorkingOrder.mutate(
        {
          symbol: coin.symbol,
          side,
          quantity: qty,
          triggerPrice: limitPx,
          attachStopLoss: hasSl ? slNum : undefined,
          attachTakeProfit: hasTp ? tpNum : undefined,
        },
        {
          onSuccess: () => {
            setReceipt({ working: true, side, symbol: coin.symbol, quantity: qty, price: limitPx });
            setTicketSl("");
            setTicketTp("");
          },
        },
      );
      return;
    }

    placeOrder.mutate(
      { symbol: coin.symbol, side, quantity: qty },
      {
        onSuccess: (result) => {
          showReceipt(side)(result);
          // The entry filled: park its SL/TP on the fresh position, sized to what
          // actually filled and running opposite the entry. Each exit carries its
          // own key so the two don't collide.
          const exitSide = side === "BUY" ? "SELL" : "BUY";
          const filled = Number(result.order.quantity);
          if (hasSl)
            placeWorkingOrder.mutate({
              symbol: coin.symbol,
              side: exitSide,
              quantity: filled,
              triggerPrice: slNum,
              type: "STOP",
              reduceOnly: true,
              idempotencyKey: crypto.randomUUID(),
            });
          if (hasTp)
            placeWorkingOrder.mutate({
              symbol: coin.symbol,
              side: exitSide,
              quantity: filled,
              triggerPrice: tpNum,
              type: "TAKE_PROFIT",
              reduceOnly: true,
              idempotencyKey: crypto.randomUUID(),
            });
          setTicketSl("");
          setTicketTp("");
        },
      },
    );
  };

  /**
   * Point the ticket at a position, ready to extend it. Adding to a short
   * means selling more, not buying — buying would cover it.
   */
  const addTo = (target, signedQuantity) => {
    setReceipt(null);
    setCloseArmed(null);
    setSide(signedQuantity < 0 ? "SELL" : "BUY");
    if (target !== coin.symbol) setParams({ symbol: target });
  };

  /**
   * Flatten a position at market. A long is closed by selling, a short by
   * buying it back, so the side depends on which way the position runs.
   */
  const closePosition = (target, signedQuantity) => {
    const exitSide = signedQuantity < 0 ? "BUY" : "SELL";
    setReceipt(null);
    placeOrder.mutate(
      { symbol: target, side: exitSide, quantity: Number(Math.abs(signedQuantity).toFixed(8)) },
      {
        onSuccess: (result) => {
          setCloseArmed(null);
          showReceipt(exitSide)(result);
        },
      },
    );
  };

  // Arm the SL/TP form for one position, starting from empty fields.
  const armSLTP = (symbol) => {
    setSltpArmed(symbol);
    setSlPrice("");
    setTpPrice("");
  };

  /**
   * Attach a stop-loss and/or a take-profit to a held position. Both are
   * reduce-only working orders whose side runs opposite the holding — a long is
   * closed by selling, a short by buying — sized to the whole position. Each
   * carries its own idempotency key so the two don't collide.
   */
  const placeSLTP = (holding) => {
    const qty = Math.abs(Number(holding.quantity));
    const exitSide = Number(holding.quantity) > 0 ? "SELL" : "BUY";
    const legs = [];
    if (Number(slPrice) > 0) legs.push({ triggerPrice: Number(slPrice), type: "STOP" });
    if (Number(tpPrice) > 0) legs.push({ triggerPrice: Number(tpPrice), type: "TAKE_PROFIT" });

    legs.forEach((leg) =>
      placeWorkingOrder.mutate({
        symbol: holding.symbol,
        side: exitSide,
        quantity: qty,
        triggerPrice: leg.triggerPrice,
        type: leg.type,
        reduceOnly: true,
        idempotencyKey: crypto.randomUUID(),
      }),
    );
    setSltpArmed(null);
  };

  /**
   * Under the chart, the way every trading terminal stacks it: the market on
   * top, what you hold in it underneath, the ticket alongside. Above the chart
   * it pushed the candles out of the viewport, which is the one thing this
   * page cannot afford to do.
   */
  const positionsPanel = (
    // Grows to take whatever height the ticket column leaves over, so the page
    // ends in one clean edge instead of a short panel with dead space beneath
    // it. `min-h-0` because a flex child will not shrink below its content
    // without it, which would push the panel past the bottom on a long list.
    <Panel
      title="Open positions"
      bodyClassName="flex min-h-0 flex-1 flex-col p-0"
      // Third on a phone, below the chart and the ticket. `flex-1` only bites
      // from xl, where the wrapper is a real flex column — on a phone this is a
      // grid item and sizes to its content.
      className="order-3 flex min-h-0 flex-col xl:order-0 xl:flex-1"
    >
      {portfolio.isPending ? (
        <Loading label="Loading positions" />
      ) : portfolio.data?.holdings.length ? (
        <>
          <div
            className={`hidden gap-4 border-b border-line px-5 py-3 text-xs text-faint sm:px-6 lg:grid ${POSITION_GRID}`}
          >
            <span>Market</span>
            <span className="text-right">Quantity</span>
            <span className="text-right">Avg price</span>
            <span className="text-right">Market price</span>
            <span className="text-right">P&L</span>
            <span />
          </div>

          <ul>
            {portfolio.data.holdings.map((holding) => {
              const pnl = Number(holding.unrealizedPnl);
              const quantity = Number(holding.quantity);
              const closing = closeArmed === holding.symbol;

              return (
                <li
                  key={holding.symbol}
                  className={`grid grid-cols-[1fr_auto] items-center gap-3 border-b border-line px-5 py-3 transition-colors last:border-b-0 hover:bg-foreground/2 sm:gap-4 sm:px-6 ${POSITION_GRID}`}
                >
                  <CoinCell
                    symbol={holding.symbol}
                    badge={holding.side === "SHORT" && <SideBadge side="SHORT" />}
                    sub={
                      <span className="tabular lg:hidden">
                        {quantity} @ {formatPrice(Number(holding.averagePrice))}
                      </span>
                    }
                  />

                  <span className="tabular hidden text-right text-sm text-muted-foreground lg:block">
                    {quantity}
                  </span>
                  <span className="tabular hidden text-right text-sm text-muted-foreground lg:block">
                    {formatPrice(Number(holding.averagePrice))}
                  </span>
                  <span className="tabular hidden text-right text-sm text-foreground lg:block">
                    {formatPrice(Number(holding.marketPrice))}
                  </span>
                  <span
                    className={`tabular text-right text-sm font-medium ${pnl >= 0 ? "text-gain" : "text-loss"}`}
                  >
                    {signedUsd(pnl)}
                  </span>

                  <div className="col-span-2 lg:col-span-1">
                    <PositionActions
                      armed={closing}
                      pending={placeOrder.isPending}
                      cooldown={cooldown}
                      onAdd={() => addTo(holding.symbol, quantity)}
                      onArm={() => setCloseArmed(holding.symbol)}
                      onCancel={() => setCloseArmed(null)}
                      onConfirm={() => closePosition(holding.symbol, quantity)}
                      onSLTP={() => armSLTP(holding.symbol)}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        // Centred in whatever height the panel has been stretched to, so an
        // empty book reads as a deliberate resting state rather than as a
        // panel that failed to fill itself.
        <p className="grid flex-1 place-content-center px-5 py-8 text-center text-sm text-muted-foreground sm:px-6">
          No open positions yet.{" "}
          <span className="text-faint">
            Anything you buy or short appears here, with its live P&L and a one-click exit.
          </span>
        </p>
      )}
    </Panel>
  );

  // Open (not-yet-filled) orders. Hidden entirely when the book is empty — an
  // empty "Open orders" panel is noise on a page that is mostly chart.
  const openOrders = workingOrders.data?.orders ?? [];

  const startEdit = (order) => {
    setEditingId(order.id);
    setEditPrice(String(Number(order.triggerPrice)));
    setEditQty(String(Number(order.quantity)));
  };
  const saveEdit = (order) => {
    editWorkingOrder.mutate(
      { id: order.id, triggerPrice: Number(editPrice), quantity: Number(editQty) },
      { onSuccess: () => setEditingId(null) },
    );
  };

  const openOrdersPanel = openOrders.length ? (
    <Panel title="Open orders" bodyClassName="p-0" className="order-5 xl:order-0">
      <ul>
        {openOrders.map((order) => (
          <li
            key={order.id}
            className="flex items-center justify-between gap-3 border-b border-line px-5 py-3 last:border-b-0 sm:px-6"
          >
            <div className="min-w-0">
              <p className="flex items-center gap-2 text-sm">
                <span
                  className={`rounded-sm px-1.5 py-px text-[10px] font-bold tracking-wide ${
                    order.side === "BUY" ? "bg-gain/20 text-gain" : "bg-loss/20 text-loss"
                  }`}
                >
                  {order.side} {typeLabel(order.type)}
                </span>
                <span className="truncate font-medium text-foreground">
                  {tickerOf(order.symbol)}
                </span>
              </p>
              <p className="tabular mt-1 text-xs text-muted-foreground">
                {Number(order.quantity)} {tickerOf(order.symbol)} @{" "}
                {formatPrice(Number(order.triggerPrice))}
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => startEdit(order)}
                className="rounded-full border border-line px-3 py-1.5 text-[11px] text-muted-foreground transition-colors hover:border-brand/50 hover:text-brand focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none"
              >
                Edit
              </button>
              <button
                type="button"
                onClick={() => cancelWorkingOrder.mutate(order.id)}
                disabled={cancelWorkingOrder.isPending}
                className="rounded-full border border-line px-3 py-1.5 text-[11px] text-muted-foreground transition-colors hover:border-loss/50 hover:text-loss focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none disabled:opacity-50"
              >
                Cancel
              </button>
            </div>
          </li>
        ))}
      </ul>
    </Panel>
  ) : null;

  return (
    <div className="grid gap-3 p-3 sm:p-4 xl:grid-cols-[minmax(0,1fr)_17.5rem]">
      {/* `contents` dissolves this wrapper on a phone so all four panels become
          items of the page grid directly, which is the only way to interleave
          the two columns — the ticket has to land between the chart and the
          positions, and it lives in the other column. From xl the wrapper
          becomes a real flex column again and the order classes reset. */}
      <div className="contents xl:flex xl:min-w-0 xl:flex-col xl:gap-3">
        {/* The chart leads the page, and carries the market it is drawing in
            its own header — picker, live price and change together, the way a
            terminal states them once directly above the candles. The account
            facts that used to sit in a band up here now live in the details
            panel beside the ticket, where they are read while sizing an order
            rather than while reading the chart. */}
        {/* Chart and order book share a row from xl: the book is read against
            the candles, and the ticket beside them stays on the same screen.
            `contents` keeps both as plain items of the page grid on a phone. */}
        <div
          className={`contents xl:grid xl:gap-3 ${
            bookOpen ? "xl:grid-cols-[minmax(0,1fr)_15rem]" : "xl:grid-cols-[minmax(0,1fr)]"
          }`}
        >
        <Panel
          className="order-1 xl:order-0"
          bodyClassName="h-95 overflow-hidden rounded-b-2xl p-0 lg:h-[clamp(29rem,calc(100vh-9.5rem),60rem)]"
          header={
            <div className="flex w-full flex-wrap items-center justify-between gap-x-5 gap-y-3">
              <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
                <MarketSelect
                  symbols={listed.map((option) => option.symbol)}
                  value={coin.symbol}
                  prices={prices}
                  onChange={(next) => setParams({ symbol: next })}
                />

                <div className="flex items-baseline gap-2.5">
                  <span
                    className={`tabular font-display text-xl font-bold tracking-[-0.03em] ${
                      isUp ? "text-gain" : "text-loss"
                    }`}
                  >
                    {formatPrice(price)}
                  </span>
                  <span
                    className={`tabular text-xs font-semibold ${isUp ? "text-gain" : "text-loss"}`}
                  >
                    {signedPercent(ticker?.changePct)}
                  </span>
                </div>

                <LiveDot status={status} />
              </div>

              {/* ml-auto keeps these controls on the right even when the header
                  wraps them onto their own line — without it they fall to the
                  left of the wrapped row. */}
              <div className="ml-auto flex items-center gap-4">
              <div className="flex items-center gap-1.5">
                {/* Appears once the chart has been panned or zoomed; restores
                    the default view, parked just before the timeframe controls. */}
                {chartZoomed && (
                  <Hint label="Reset chart">
                    <button
                      type="button"
                      aria-label="Reset chart view"
                      onClick={() => resetView.current?.()}
                      className="grid size-7 place-content-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none"
                    >
                      <RotateCcw className="size-3.5" strokeWidth={2} />
                    </button>
                  </Hint>
                )}

                <div role="radiogroup" aria-label="Candle interval" className="flex gap-1">
                  {RANGES.map((option) => (
                    <button
                      key={option.label}
                      type="button"
                      role="radio"
                      aria-checked={range === option.label}
                      onClick={() => setRange(option.label)}
                      className={`rounded-full px-3 py-1 text-[11px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none ${
                        range === option.label
                          ? "bg-brand text-ink"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
                <Hint label={bookOpen ? "Hide order book" : "Show order book"}>
                  <button
                    type="button"
                    onClick={toggleBook}
                    aria-pressed={bookOpen}
                    aria-label={bookOpen ? "Hide order book" : "Show order book"}
                    className="grid size-7 place-content-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none"
                  >
                    {bookOpen ? (
                      <PanelRightClose className="size-4" strokeWidth={2} />
                    ) : (
                      <PanelRightOpen className="size-4" strokeWidth={2} />
                    )}
                  </button>
                </Hint>
              </div>
              </div>
            </div>
          }
        >
          {candles.length ? (
            <CandleChart
              data={candles}
              theme={resolved}
              livePrice={price}
              drawable
              resetViewRef={resetView}
              onZoomedChange={setChartZoomed}
              position={
                heldQuantity
                  ? { entry: Number(held.averagePrice), quantity: heldQuantity }
                  : null
              }
            />
          ) : candlesFailed ? (
            <div className="grid h-full place-content-center px-5 text-center">
              <p className="text-sm text-foreground">Couldn't load candles for {coin.ticker}</p>
              <p className="mx-auto mt-1.5 max-w-[46ch] text-xs leading-relaxed text-muted-foreground">
                Check the Orbit API is running, then switch timeframe to retry.
              </p>
            </div>
          ) : (
            <Loading label="Loading candles" />
          )}
        </Panel>

        {/* Clicking a level turns the ticket into a limit order at that price. */}
        {bookOpen && (
        <OrderBook
          symbol={coin.symbol}
          onCollapse={toggleBook}
          className="order-6 xl:order-0"
          onPickPrice={(picked) => {
            setOrderType("LIMIT");
            setLimitPrice(String(picked));
          }}
        />
        )}
        </div>

        {positionsPanel}
        {openOrdersPanel}
      </div>

      <div className="contents xl:flex xl:flex-col xl:gap-3">
        <Panel title="Place order" className="order-2 xl:order-0">
          {/* Market fills now; Limit parks until the market reaches your price. */}
          <div
            role="radiogroup"
            aria-label="Order type"
            className="mb-3 grid grid-cols-2 gap-1 rounded-full border border-line p-1"
          >
            {["MARKET", "LIMIT"].map((option) => (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={orderType === option}
                onClick={() => {
                  setOrderType(option);
                  setReceipt(null);
                  // Seed the limit field with the live price, the usual starting
                  // point, so the user nudges from there rather than typing it.
                  if (option === "LIMIT" && !limitPrice && price) setLimitPrice(String(price));
                }}
                className={`rounded-full py-1.5 text-[11px] font-semibold transition-colors focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none ${
                  orderType === option
                    ? "bg-foreground/10 text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {option === "MARKET" ? "Market" : "Limit"}
              </button>
            ))}
          </div>

          <div
            role="radiogroup"
            aria-label="Order side"
            className="grid grid-cols-2 gap-1 rounded-full border border-line p-1"
          >
            {["BUY", "SELL"].map((option) => (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={side === option}
                onClick={() => {
                  setSide(option);
                  setReceipt(null);
                }}
                className={`rounded-full py-2 text-xs font-semibold transition-colors focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none ${
                  side === option
                    ? option === "BUY"
                      ? "bg-gain text-on-gain"
                      : "bg-loss text-on-loss"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {option === "BUY" ? "Buy" : "Sell"}
              </button>
            ))}
          </div>

          {orderType === "LIMIT" && (
            <label className="mt-4 block">
              <span className="font-mono text-[11px] tracking-[0.14em] text-faint uppercase">
                Limit price (USDT)
              </span>
              <div className="relative mt-2">
                <span className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-sm text-faint">
                  $
                </span>
                <input
                  value={limitPrice}
                  onChange={(event) => setLimitPrice(event.target.value.replace(/[^0-9.]/g, ""))}
                  inputMode="decimal"
                  placeholder={price ? String(price) : "0.00"}
                  className="tabular w-full rounded-xl border border-line bg-panel-2 py-3 pr-3.5 pl-7 font-display text-lg font-bold tracking-[-0.02em] text-foreground transition-colors focus:border-brand/50 focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none"
                />
              </div>
            </label>
          )}

          <label className="mt-4 block">
            <span className="font-mono text-[11px] tracking-[0.14em] text-faint uppercase">
              {side === "BUY" ? "Spend (USDT)" : "Sell value (USDT)"}
            </span>
            <div className="relative mt-2">
              <span className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-sm text-faint">
                $
              </span>
              <input
                value={amount}
                onChange={(event) => setAmount(event.target.value.replace(/[^0-9.]/g, ""))}
                inputMode="decimal"
                className="tabular w-full rounded-xl border border-line bg-panel-2 py-3 pr-3.5 pl-7 font-display text-lg font-bold tracking-[-0.02em] text-foreground transition-colors focus:border-brand/50 focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none"
              />
            </div>
          </label>

          <div className="mt-2 grid grid-cols-4 gap-1.5">
            {[25, 50, 75, 100].map((pct) => (
              <button
                key={pct}
                type="button"
                onClick={() =>
                  setAmount(
                    String(
                      side === "BUY"
                        ? Math.floor((cash * pct) / 100)
                        : // Percentage of what you can sell: the holding plus
                          // whatever short exposure margin still allows.
                          Math.floor(((longQuantity * (price ?? 0) + shortCapacity) * pct) / 100),
                    ),
                  )
                }
                className="rounded-full border border-line py-1.5 text-[11px] text-muted-foreground transition-colors hover:border-brand/50 hover:text-brand focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none"
              >
                {pct}%
              </button>
            ))}
          </div>

          {/* Optional SL/TP on the entry — a learning platform puts risk
              management in front of you on every trade, not as an afterthought.
              Leave them empty to skip. */}
          <div className="mt-4 rounded-xl border border-line bg-panel-2/40 p-3">
            <div className="mb-2.5 flex items-baseline justify-between gap-2">
              <p className="font-mono text-[10px] tracking-[0.14em] text-faint uppercase">
                Risk management · SL / TP{" "}
                <span className="font-sans tracking-normal normal-case">(optional)</span>
              </p>
              {entryRef > 0 && (
                <span className="tabular shrink-0 text-[10px] text-faint">
                  Entry <span className="text-muted-foreground">{formatPrice(entryRef)}</span>
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className="font-mono text-[10px] tracking-[0.14em] text-loss/80 uppercase">
                  Stop loss
                </span>
                <div className="relative mt-1">
                  <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-sm text-faint">
                    $
                  </span>
                  <input
                    value={ticketSl}
                    onChange={(event) => setTicketSl(event.target.value.replace(/[^0-9.]/g, ""))}
                    inputMode="decimal"
                    placeholder="0.00"
                    className={`tabular w-full rounded-lg border bg-panel-2 py-2 pr-2.5 pl-6 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none ${
                      ticketSlBad ? "border-loss/60" : "border-line focus:border-brand/50"
                    }`}
                  />
                </div>
                {entryRef > 0 && (
                  <div className="mt-1.5 flex gap-1" title="Risk this share of your balance">
                    {RISK_PCTS.map((p) => (
                      <button
                        key={p}
                        type="button"
                        disabled={!canRiskSize}
                        onClick={() => setTicketSl(stopAtRisk(entryRef, p, quantity, cash, buying))}
                        className="tabular flex-1 rounded border border-line py-0.5 text-[10px] text-muted-foreground transition-colors hover:border-loss/50 hover:text-loss focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-line disabled:hover:text-muted-foreground"
                      >
                        {p}%
                      </button>
                    ))}
                  </div>
                )}
                <span className="tabular mt-1 block text-[10px]">
                  {ticketSlRiskPct != null ? (
                    <span className="text-loss">
                      Risk {formatUsd(ticketSlRisk)} · {ticketSlRiskPct.toFixed(2)}% of bal
                    </span>
                  ) : ticketSlPct != null ? (
                    <span className="text-loss">Risk −{ticketSlPct.toFixed(2)}%</span>
                  ) : (
                    <span className="text-faint">
                      {canRiskSize ? "% of balance to risk" : "Set a quantity first"}
                    </span>
                  )}
                </span>
              </label>
              <label className="block">
                <span className="font-mono text-[10px] tracking-[0.14em] text-gain/80 uppercase">
                  Take profit
                </span>
                <div className="relative mt-1">
                  <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-sm text-faint">
                    $
                  </span>
                  <input
                    value={ticketTp}
                    onChange={(event) => setTicketTp(event.target.value.replace(/[^0-9.]/g, ""))}
                    inputMode="decimal"
                    placeholder="0.00"
                    className={`tabular w-full rounded-lg border bg-panel-2 py-2 pr-2.5 pl-6 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none ${
                      ticketTpBad ? "border-loss/60" : "border-line focus:border-brand/50"
                    }`}
                  />
                </div>
                {entryRef > 0 && (
                  <div className="mt-1.5 flex gap-1">
                    {TP_PCTS.map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => setTicketTp(levelAtPct(entryRef, p, buying))}
                        className="tabular flex-1 rounded border border-line py-0.5 text-[10px] text-muted-foreground transition-colors hover:border-gain/50 hover:text-gain focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none"
                      >
                        {p}%
                      </button>
                    ))}
                  </div>
                )}
                <span className="tabular mt-1 block text-[10px]">
                  {ticketTpPct != null ? (
                    <span className="text-gain">Reward +{ticketTpPct.toFixed(2)}%</span>
                  ) : (
                    <span className="text-faint">{buying ? "Above entry" : "Below entry"}</span>
                  )}
                </span>
              </label>
            </div>
            {ticketRR != null && (
              <p className="mt-2 flex items-center gap-1.5 text-[10px] text-muted-foreground">
                Risk / reward
                <span className="tabular rounded-full bg-foreground/8 px-1.5 py-px font-semibold text-foreground">
                  1 : {ticketRR.toFixed(2)}
                </span>
              </p>
            )}
            {(ticketSlBad || ticketTpBad) && (
              <p className="mt-2 text-[11px] text-loss">
                {buying
                  ? "For a buy: stop below the entry, target above."
                  : "For a sell: stop above the entry, target below."}
              </p>
            )}
          </div>

          <dl className="mt-4 divide-y divide-line border-y border-line text-[11px]">
            {[
              ["Quantity", `${quantity ? quantity.toFixed(6) : "0.000000"} ${coin.ticker}`],
              ["Order value", formatUsd(spend)],
              // Only the part of the order that touches cash. Opening a short
              // brings nothing in — the proceeds are owed back, not earned —
              // so the balance sits still until the short is bought back.
              ["Cash after", formatUsd(cashAfter)],
              ...(newExposure > 0
                ? [["Short proceeds", "Not credited — held against the position"]]
                : []),
              ...(heldQuantity < 0 && side === "BUY"
                ? [["Books P&L on cover", signedUsd(coverPnl)]]
                : []),
              // Shorting figures only once shorting is actually in play. On a
              // plain long they are two rows of zeroes between the reader and
              // the button, and the details panel already carries the room.
              ...(currentExposure > 0 || newExposure > 0
                ? [
                    ["Short exposure after", formatUsd(currentExposure + newExposure)],
                    ["Short room", formatUsd(shortCapacity)],
                  ]
                : []),
            ].map(([label, value]) => (
              <div key={label} className="flex justify-between gap-3 py-2">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="tabular text-foreground">{value}</dd>
              </div>
            ))}
          </dl>

          {/* Margin health, shown only once something is actually shorted. */}
          {portfolio.data?.marginRatio && (
            <div
              className={`mt-3 rounded-xl border px-3.5 py-2.5 text-[11px] ${
                portfolio.data.atRisk
                  ? "border-loss/40 bg-loss/10 text-loss"
                  : "border-line bg-panel-2 text-muted-foreground"
              }`}
            >
              <p className="tabular">
                Margin {portfolio.data.marginRatio}× · exposure{" "}
                {formatUsd(Number(portfolio.data.shortNotional))}
              </p>
              <p className="mt-0.5 leading-relaxed">
                {portfolio.data.atRisk
                  ? "Close to a forced liquidation. Cover a short or add nothing further."
                  : "Shorts are closed automatically if this reaches 1×."}
              </p>
            </div>
          )}

          {(warning || orderError) && (
            <p className="mt-3 rounded-xl border border-loss/30 bg-loss/10 px-3.5 py-2.5 text-[11px] leading-relaxed text-loss">
              {warning ??
                (cooldown > 0
                  ? `${orderError.message} Try again in ${cooldown}s.`
                  : orderError.message)}
            </p>
          )}

          {receipt &&
            (receipt.working ? (
              <div className="mt-3 rounded-xl border border-brand/30 bg-brand/10 px-3.5 py-2.5 text-[11px] text-brand">
                <p className="font-medium">
                  Limit order placed — {receipt.side === "BUY" ? "buy" : "sell"} {receipt.quantity}{" "}
                  {tickerOf(receipt.symbol)} at {formatPrice(receipt.price)}
                </p>
                <p className="tabular mt-0.5 text-muted-foreground">
                  Fills automatically when the market reaches your price — see Open orders.
                </p>
              </div>
            ) : (
              <div className="mt-3 rounded-xl border border-gain/30 bg-gain/10 px-3.5 py-2.5 text-[11px] text-gain">
                <p className="font-medium">
                  {receipt.side === "BUY" ? "Bought" : "Sold"} {receipt.quantity}{" "}
                  {tickerOf(receipt.symbol)} at {formatPrice(receipt.price)}
                </p>
                {receipt.realizedPnl != null && (
                  <p className="tabular mt-0.5 text-muted-foreground">
                    Realised {signedUsd(receipt.realizedPnl)}
                  </p>
                )}
              </div>
            ))}

          <button
            type="button"
            onClick={submit}
            disabled={blocked}
            aria-busy={isPlacing}
            className={`mt-4 flex w-full items-center justify-center gap-2 rounded-full py-3 text-sm font-semibold transition-all focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-panel focus-visible:outline-none ${
              blocked
                ? "cursor-not-allowed bg-foreground/10 text-faint"
                : side === "BUY"
                  ? "bg-gain text-on-gain hover:brightness-110"
                  : "bg-loss text-on-loss hover:brightness-110"
            }`}
          >
            {isPlacing && <Spinner />}
            {isPlacing
              ? "Placing…"
              : cooldown > 0
                ? `Wait ${cooldown}s`
                : orderType === "LIMIT"
                  ? `Place ${side === "BUY" ? "buy" : "sell"} limit`
                  : `${side === "BUY" ? "Buy" : "Sell"} ${coin.ticker}`}
          </button>

          <p className="mt-3 text-[11px] leading-relaxed text-faint">
            Orders execute against your virtual balance at the server's price.
          </p>
        </Panel>

        {/* The facts you check while sizing an order, kept beside the ticket
            rather than above the chart: what the market is doing, what you
            already hold in it, and what you have left to spend. */}
        {/* The market is the panel's header rather than a first row inside it.
            This sits at the bottom of a column taller than most windows, so
            whichever edge of it you can see has to say which coin you are
            looking at — a "Details" title would waste that line. */}
        <Panel
          className="order-4 xl:order-0"
          bodyClassName="py-1"
          header={
            <div className="flex items-center justify-between gap-3">
              <CoinCell symbol={coin.symbol} size="sm" />
              <div className="shrink-0 text-right leading-tight">
                <p
                  className={`tabular font-display text-base font-bold tracking-[-0.03em] ${
                    isUp ? "text-gain" : "text-loss"
                  }`}
                >
                  {formatPrice(price)}
                </p>
                <p
                  className={`tabular text-[11px] font-semibold ${isUp ? "text-gain" : "text-loss"}`}
                >
                  {signedPercent(ticker?.changePct)}
                </p>
              </div>
            </div>
          }
        >
          <Detail
            label="24h volume"
            value={formatVolume(ticker?.quoteVolume)}
            hint="Traded on Binance"
          />
          <Detail
            label="Your position"
            value={heldQuantity ? QUANTITY.format(Math.abs(heldQuantity)) : "None"}
            tone={
              heldQuantity
                ? Number(held?.unrealizedPnl ?? 0) >= 0
                  ? "text-gain"
                  : "text-loss"
                : "text-foreground"
            }
            hint={
              heldQuantity
                ? `${heldQuantity < 0 ? "Short" : "Long"} ${coin.ticker} · ${signedUsd(
                    Number(held?.unrealizedPnl ?? 0),
                  )}`
                : `No ${coin.ticker} held`
            }
          />
          <Detail
            label="Available balance"
            value={formatUsd(cash)}
            hint={
              currentExposure > 0
                ? `${formatUsd(currentExposure)} shorted · room ${formatUsd(shortCapacity)}`
                : `Short room ${formatUsd(shortCapacity)}`
            }
          />
        </Panel>
      </div>

      {/* Edit an open order — trigger price and size — in a focused modal
          rather than inline, so the order book stays readable while you work. */}
      {(() => {
        const editingOrder = openOrders.find((o) => o.id === editingId);
        const editInvalid = !(Number(editPrice) > 0) || !(Number(editQty) > 0);
        return (
          <Dialog
            open={Boolean(editingId)}
            onOpenChange={(open) => {
              if (!open) setEditingId(null);
            }}
          >
            <DialogContent>
              <DialogTitle>Edit order</DialogTitle>
              <DialogDescription>
                {editingOrder
                  ? `${editingOrder.side} ${typeLabel(editingOrder.type)} · ${tickerOf(editingOrder.symbol)}`
                  : "Adjust the trigger price and size."}
              </DialogDescription>

              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="font-mono text-[10px] tracking-[0.14em] text-faint uppercase">
                    Trigger price
                  </span>
                  <input
                    value={editPrice}
                    onChange={(event) =>
                      setEditPrice(event.target.value.replace(/[^0-9.]/g, ""))
                    }
                    inputMode="decimal"
                    autoFocus
                    className="tabular mt-1 w-full rounded-lg border border-line bg-panel-2 px-2.5 py-1.5 text-sm text-foreground focus:border-brand/50 focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none"
                  />
                </label>
                <label className="block">
                  <span className="font-mono text-[10px] tracking-[0.14em] text-faint uppercase">
                    Quantity
                  </span>
                  <input
                    value={editQty}
                    onChange={(event) =>
                      setEditQty(event.target.value.replace(/[^0-9.]/g, ""))
                    }
                    inputMode="decimal"
                    className="tabular mt-1 w-full rounded-lg border border-line bg-panel-2 px-2.5 py-1.5 text-sm text-foreground focus:border-brand/50 focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none"
                  />
                </label>
              </div>

              {editWorkingOrder.isError && (
                <p className="text-[11px] text-loss">{editWorkingOrder.error.message}</p>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingId(null)}
                  className="rounded-full border border-line px-4 py-1.5 text-[12px] text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => editingOrder && saveEdit(editingOrder)}
                  disabled={editInvalid || editWorkingOrder.isPending}
                  className="rounded-full bg-brand px-4 py-1.5 text-[12px] font-semibold text-ink transition-colors hover:brightness-110 focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {editWorkingOrder.isPending ? "Saving…" : "Save"}
                </button>
              </div>
            </DialogContent>
          </Dialog>
        );
      })()}

      {/* Set a stop-loss and/or take-profit on an open position, in a modal.
          A long is protected below / targeted above the market; a short the
          other way round — we validate each leg against the live price. */}
      {(() => {
        const sltpHolding = portfolio.data?.holdings.find((h) => h.symbol === sltpArmed);
        const mkt = sltpHolding ? Number(sltpHolding.marketPrice) : 0;
        const isLong = sltpHolding ? Number(sltpHolding.quantity) > 0 : true;
        const slNum = Number(slPrice);
        const tpNum = Number(tpPrice);
        const slBad = slNum > 0 && (isLong ? slNum >= mkt : slNum <= mkt);
        const tpBad = tpNum > 0 && (isLong ? tpNum <= mkt : tpNum >= mkt);
        const nothingSet = !(slNum > 0) && !(tpNum > 0);
        const sltpInvalid = nothingSet || slBad || tpBad;
        const slPct = mkt > 0 && slNum > 0 && !slBad ? (Math.abs(mkt - slNum) / mkt) * 100 : null;
        const tpPct = mkt > 0 && tpNum > 0 && !tpBad ? (Math.abs(tpNum - mkt) / mkt) * 100 : null;
        const rr = slPct && tpPct ? tpPct / slPct : null;
        const sltpQty = sltpHolding ? Math.abs(Number(sltpHolding.quantity)) : 0;
        const canRiskSize = sltpQty > 0 && cash > 0 && mkt > 0;
        const slRisk = slPct != null ? sltpQty * Math.abs(mkt - slNum) : null;
        const slRiskPct = slRisk != null && cash > 0 ? (slRisk / cash) * 100 : null;
        return (
          <Dialog
            open={Boolean(sltpArmed)}
            onOpenChange={(open) => {
              if (!open) setSltpArmed(null);
            }}
          >
            <DialogContent>
              <DialogTitle>Stop-loss & take-profit</DialogTitle>
              <DialogDescription>
                {sltpHolding
                  ? `${isLong ? "Long" : "Short"} ${tickerOf(sltpHolding.symbol)} · market ${formatPrice(mkt)}`
                  : "Protect and target an open position."}
              </DialogDescription>

              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="font-mono text-[10px] tracking-[0.14em] text-loss/80 uppercase">
                    Stop-loss price
                  </span>
                  <div className="relative mt-1.5">
                    <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-faint">
                      $
                    </span>
                    <input
                      value={slPrice}
                      onChange={(event) =>
                        setSlPrice(event.target.value.replace(/[^0-9.]/g, ""))
                      }
                      inputMode="decimal"
                      autoFocus
                      placeholder="0.00"
                      className={`tabular w-full rounded-lg border bg-panel-2 py-2.5 pr-3 pl-7 text-base text-foreground focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none ${
                        slBad ? "border-loss" : "border-line focus:border-brand/50"
                      }`}
                    />
                  </div>
                  {mkt > 0 && (
                    <div className="mt-1.5 flex gap-1" title="Risk this share of your balance">
                      {RISK_PCTS.map((p) => (
                        <button
                          key={p}
                          type="button"
                          disabled={!canRiskSize}
                          onClick={() => setSlPrice(stopAtRisk(mkt, p, sltpQty, cash, isLong))}
                          className="tabular flex-1 rounded border border-line py-1 text-[11px] text-muted-foreground transition-colors hover:border-loss/50 hover:text-loss focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          {p}%
                        </button>
                      ))}
                    </div>
                  )}
                  <span className="tabular mt-1 block text-[10px]">
                    {slRiskPct != null ? (
                      <span className="text-loss">
                        Risk {formatUsd(slRisk)} · {slRiskPct.toFixed(2)}% of bal
                      </span>
                    ) : slPct != null ? (
                      <span className="text-loss">Risk −{slPct.toFixed(2)}%</span>
                    ) : (
                      <span className="text-faint">% of balance to risk</span>
                    )}
                  </span>
                </label>
                <label className="block">
                  <span className="font-mono text-[10px] tracking-[0.14em] text-gain/80 uppercase">
                    Take-profit price
                  </span>
                  <div className="relative mt-1.5">
                    <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-faint">
                      $
                    </span>
                    <input
                      value={tpPrice}
                      onChange={(event) =>
                        setTpPrice(event.target.value.replace(/[^0-9.]/g, ""))
                      }
                      inputMode="decimal"
                      placeholder="0.00"
                      className={`tabular w-full rounded-lg border bg-panel-2 py-2.5 pr-3 pl-7 text-base text-foreground focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none ${
                        tpBad ? "border-loss" : "border-line focus:border-brand/50"
                      }`}
                    />
                  </div>
                  {mkt > 0 && (
                    <div className="mt-1.5 flex gap-1">
                      {TP_PCTS.map((p) => (
                        <button
                          key={p}
                          type="button"
                          onClick={() => setTpPrice(levelAtPct(mkt, p, isLong))}
                          className="tabular flex-1 rounded border border-line py-1 text-[11px] text-muted-foreground transition-colors hover:border-gain/50 hover:text-gain focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none"
                        >
                          {p}%
                        </button>
                      ))}
                    </div>
                  )}
                  <span className="tabular mt-1 block text-[10px]">
                    {tpPct != null ? (
                      <span className="text-gain">Reward +{tpPct.toFixed(2)}%</span>
                    ) : (
                      <span className="text-faint">{isLong ? "Above market" : "Below market"}</span>
                    )}
                  </span>
                </label>
              </div>

              {rr != null && (
                <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  Risk / reward
                  <span className="tabular rounded-full bg-foreground/8 px-1.5 py-px font-semibold text-foreground">
                    1 : {rr.toFixed(2)}
                  </span>
                </p>
              )}
              {slBad && (
                <p className="text-[11px] text-loss">
                  Stop-loss must sit {isLong ? "below" : "above"} the market.
                </p>
              )}
              {tpBad && (
                <p className="text-[11px] text-loss">
                  Take-profit must sit {isLong ? "above" : "below"} the market.
                </p>
              )}
              {placeWorkingOrder.isError && (
                <p className="text-[11px] text-loss">{placeWorkingOrder.error.message}</p>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setSltpArmed(null)}
                  className="rounded-full border border-line px-4 py-1.5 text-[12px] text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => sltpHolding && placeSLTP(sltpHolding)}
                  disabled={sltpInvalid || placeWorkingOrder.isPending}
                  className="rounded-full bg-brand px-4 py-1.5 text-[12px] font-semibold text-ink transition-colors hover:brightness-110 focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {placeWorkingOrder.isPending ? "Setting…" : "Set"}
                </button>
              </div>
            </DialogContent>
          </Dialog>
        );
      })()}
    </div>
  );
}
