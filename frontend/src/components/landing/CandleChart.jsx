import { useEffect, useRef, useState } from "react";
import Hint from "@/components/app/Hint";
import { CandlestickSeries, HistogramSeries, createChart } from "lightweight-charts";
import { ArrowUpRight, Crosshair, Ruler, Square, Trash2, TrendingDown, TrendingUp, Undo2 } from "lucide-react";

/**
 * How many decimals a market needs to say anything useful.
 *
 * A price scale that rounds PYTH to "0.05" is worse than no scale at all — the
 * whole day's range disappears into one tick. Derived from the price rather
 * than hardcoded, because Orbit lists whatever Binance ranks highest and that
 * spans BTC at five figures to meme coins at six decimal places.
 */
function precisionFor(price) {
  if (price == null || Number.isNaN(price)) return 2;
  if (price >= 1) return 2;
  if (price >= 0.01) return 4;
  if (price >= 0.0001) return 6;
  return 8;
}

/** The CSS tokens the chart borrows, read at paint time so themes apply. */
function palette() {
  const tokens = getComputedStyle(document.documentElement);
  return {
    gain: tokens.getPropertyValue("--color-gain").trim() || "#2DD4BF",
    loss: tokens.getPropertyValue("--color-loss").trim() || "#EF5350",
    brand: tokens.getPropertyValue("--color-brand").trim() || "#F5A524",
  };
}

// A few tool glyphs drawn as plain geometry, so the rail reads like a trading
// terminal's without lifting any proprietary icon set — just lines and dots.
function TrendLineIcon(props) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" {...props}>
      <path d="M5 19 L19 5" />
      <circle cx="5" cy="19" r="1.9" fill="currentColor" stroke="none" />
      <circle cx="19" cy="5" r="1.9" fill="currentColor" stroke="none" />
    </svg>
  );
}
function HorizontalIcon(props) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" {...props}>
      <path d="M3 12 H21" />
      <circle cx="12" cy="12" r="1.9" fill="currentColor" stroke="none" />
    </svg>
  );
}

/**
 * The drawing tools, in rail order. `id` is the shape the next drag draws;
 * `null` is the cursor, which lets the chart pan and zoom and lets existing
 * drawings be selected, moved and reshaped. Icons are open-source Lucide or
 * plain geometry — nothing here needs a new package or a paid library.
 */
const TOOLS = [
  { id: null, label: "Cursor", Icon: Crosshair },
  { id: "trend", label: "Trend line", Icon: TrendLineIcon },
  { id: "horizontal", label: "Horizontal line", Icon: HorizontalIcon },
  { id: "rect", label: "Rectangle", Icon: Square },
  { id: "arrow", label: "Arrow", Icon: ArrowUpRight },
  { id: "ruler", label: "Measure", Icon: Ruler },
  { id: "long", label: "Long position", Icon: TrendingUp },
  { id: "short", label: "Short position", Icon: TrendingDown },
];

const HANDLE = 7; // px — hit radius for an endpoint and the square drawn on it.
const EDGE = 6; // px — how close a click must land on a line or edge to grab it.

/** Distance from point p to the segment a→b, all in pixels. */
function distToSegment(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * Candlestick chart with a volume histogram beneath it.
 *
 * Volume shares the price pane rather than taking its own, pinned to the lower
 * fifth — the arrangement every trading terminal uses, because volume is read
 * against the candle directly above it.
 *
 * Colours come from the CSS tokens rather than repeated hex values, so the
 * chart follows --color-gain / --color-loss like every other price in the UI.
 *
 * `position` is optional: pass `{ entry, quantity }` for a held position and
 * the chart draws the entry line every terminal draws, with the live P&L in a
 * tag beside it. Quantity is signed, so a short works out of the box — price
 * falling below entry is a gain.
 *
 * `drawable` turns on the drawing layer: a left rail of tools (trend line,
 * horizontal line, rectangle, arrow, measure, long/short position) over a
 * canvas. Shapes are
 * anchored to chart coordinates (a logical bar index and a price), so they
 * stay glued to the candles through pan and zoom. In cursor mode a shape can
 * be clicked to select it, dragged to move it, grabbed by an endpoint to
 * reshape it, and removed with Delete.
 */
export default function CandleChart({
  data,
  theme = "light",
  livePrice,
  position,
  drawable = false,
  // Lets the page host the reset control (e.g. beside the timeframe buttons):
  // `onZoomedChange` fires when a reset becomes available, and `resetViewRef`
  // is filled with the function that restores the default view.
  onZoomedChange,
  resetViewRef,
}) {
  const containerRef = useRef(null);
  const candleRef = useRef(null);
  const volumeRef = useRef(null);
  const chartRef = useRef(null);
  const entryLineRef = useRef(null);

  // The drawing overlay and its state. Committed shapes live in React state so
  // the rail (undo/clear/selection) can react; the in-progress shape and the
  // live edit live in refs so a drag repaints the canvas without thrashing
  // React on every pointer move. Mirror refs let the one-time pointer handlers
  // read the latest tool, shape list and selection without being re-bound.
  const overlayRef = useRef(null);
  const draftRef = useRef(null);
  const editRef = useRef(null);
  const drawingsRef = useRef([]);
  const toolRef = useRef(null);
  const selectedRef = useRef(null);
  const interactionRef = useRef(null);
  const requestDrawRef = useRef(null);
  const syncModeRef = useRef(null);
  const fitChartRef = useRef(null);
  const fittingRef = useRef(false);
  const dataLenRef = useRef(0);
  const [tool, setTool] = useState(null);
  const [drawings, setDrawings] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [zoomed, setZoomed] = useState(false);

  // Where the entry line lands in the pane, and how much room the price axis
  // takes — the tag is positioned against both so it sits on the line without
  // covering the scale.
  const [marker, setMarker] = useState(null);

  const entry = position?.entry ?? null;
  const quantity = position?.quantity ?? 0;

  const pnl = entry != null && livePrice != null && quantity ? (livePrice - entry) * quantity : null;
  const pnlPct = pnl != null ? (pnl / (entry * Math.abs(quantity))) * 100 : null;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const dark = theme === "dark";
    const line = dark ? "rgba(255,255,255," : "rgba(10,10,10,";
    const { gain, loss } = palette();

    const chart = createChart(container, {
      layout: {
        background: { color: "transparent" },
        textColor: `${line}${dark ? "0.4" : "0.45"})`,
        fontFamily: "'Inter Variable', sans-serif",
        fontSize: 11,
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: `${line}${dark ? "0.04" : "0.04"})` },
        horzLines: { color: `${line}0.06)` },
      },
      rightPriceScale: {
        borderVisible: false,
        // Room at the bottom for the volume bars to sit without overlapping
        // the price action.
        scaleMargins: { top: 0.08, bottom: 0.24 },
      },
      timeScale: {
        borderVisible: false,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 4,
      },
      crosshair: {
        mode: 1,
        vertLine: {
          color: `${line}0.35)`,
          width: 1,
          style: 3,
          labelBackgroundColor: dark ? "#232327" : "#0A0A0A",
        },
        horzLine: {
          color: `${line}0.35)`,
          width: 1,
          style: 3,
          labelBackgroundColor: dark ? "#232327" : "#0A0A0A",
        },
      },
      // TradingView-style navigation: wheel and pinch to zoom, drag to pan,
      // drag the price or time axis to stretch it, and double-click an axis to
      // snap it back to auto.
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: true,
      },
      handleScale: {
        mouseWheel: true,
        pinch: true,
        axisPressedMouseMove: { time: true, price: true },
        axisDoubleClickReset: { time: true, price: true },
      },
      kineticScroll: { touch: true, mouse: false },
      autoSize: true,
    });

    candleRef.current = chart.addSeries(CandlestickSeries, {
      upColor: gain,
      downColor: loss,
      borderUpColor: gain,
      borderDownColor: loss,
      wickUpColor: gain,
      wickDownColor: loss,
      // The moving marker on the price axis — without it there's no visual
      // anchor for "where the market is right now".
      lastValueVisible: true,
      priceLineVisible: true,
      priceLineWidth: 1,
      priceLineStyle: 2,
    });

    volumeRef.current = chart.addSeries(HistogramSeries, {
      priceFormat: { type: "volume" },
      priceScaleId: "volume",
      lastValueVisible: false,
      priceLineVisible: false,
    });

    // Its own scale, squeezed into the bottom fifth of the pane.
    chart.priceScale("volume").applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 },
      borderVisible: false,
    });

    chartRef.current = chart;

    // The default view: the most recent stretch of bars at a readable width,
    // with the latest candle at the right — not all 750 crammed edge to edge.
    // The user scrolls back or zooms out from here, exactly like TradingView.
    // The flag lets the range watcher below tell our own reset apart from a
    // user pan or zoom, so the "Reset" affordance only shows once they've moved
    // the chart.
    const fit = () => {
      fittingRef.current = true;
      const len = dataLenRef.current;
      if (!len) {
        chart.timeScale().fitContent();
        return;
      }
      const bars = Math.min(len, 160);
      chart.timeScale().setVisibleLogicalRange({ from: len - bars, to: len + 3 });
    };
    fitChartRef.current = fit;

    const onZoomRange = () => {
      if (fittingRef.current) {
        fittingRef.current = false;
        setZoomed(false);
      } else {
        setZoomed(true);
      }
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(onZoomRange);
    const onDoubleClick = () => fit();
    container.addEventListener("dblclick", onDoubleClick);

    // ---- Drawing layer -----------------------------------------------------
    // Set up only when a canvas is present (drawable). Everything is folded
    // into this effect so the subscriptions are torn down atomically with the
    // chart they point at, which avoids calling into a disposed chart.
    const overlay = overlayRef.current;
    const cleanups = [];

    if (overlay) {
      // Map a shape's stored anchor (a logical bar index + a price) to a pixel
      // on the overlay, and back. logical/price survive pan and zoom, so the
      // shape stays glued to the candles rather than to the screen.
      const toPx = (pt) => {
        const x = chart.timeScale().logicalToCoordinate(pt.logical);
        const y = candleRef.current?.priceToCoordinate(pt.price);
        return x == null || y == null ? null : { x, y };
      };
      const toData = (x, y) => {
        const logical = chart.timeScale().coordinateToLogical(x);
        const price = candleRef.current?.coordinateToPrice(y);
        return logical == null || price == null ? null : { logical, price };
      };
      const pointerPx = (event) => {
        const rect = overlay.getBoundingClientRect();
        return { x: event.clientX - rect.left, y: event.clientY - rect.top };
      };
      const pointerData = (event) => {
        const p = pointerPx(event);
        return toData(p.x, p.y);
      };

      const arrowhead = (ctx, from, to, color) => {
        const angle = Math.atan2(to.y - from.y, to.x - from.x);
        const size = 9;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(to.x, to.y);
        ctx.lineTo(to.x - size * Math.cos(angle - Math.PI / 6), to.y - size * Math.sin(angle - Math.PI / 6));
        ctx.lineTo(to.x - size * Math.cos(angle + Math.PI / 6), to.y - size * Math.sin(angle + Math.PI / 6));
        ctx.closePath();
        ctx.fill();
      };

      // Where a ray leaves the visible box, travelling forward from a through b.
      const rayExit = (a, b, w, h) => {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        if (dx === 0 && dy === 0) return b;
        let t = Infinity;
        if (dx > 0) t = Math.min(t, (w - a.x) / dx);
        if (dx < 0) t = Math.min(t, (0 - a.x) / dx);
        if (dy > 0) t = Math.min(t, (h - a.y) / dy);
        if (dy < 0) t = Math.min(t, (0 - a.y) / dy);
        return { x: a.x + dx * t, y: a.y + dy * t };
      };

      const labelBox = (ctx, x, y, lines, fill, align = "left") => {
        ctx.font = "11px 'Inter Variable', sans-serif";
        const padX = 6;
        const padY = 5;
        const lh = 14;
        const bw = Math.max(...lines.map((l) => ctx.measureText(l).width)) + padX * 2;
        const bh = lines.length * lh + padY * 2;
        const bx = align === "center" ? x - bw / 2 : x;
        ctx.fillStyle = `${fill}F0`;
        ctx.beginPath();
        ctx.roundRect(bx, y, bw, bh, 5);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        lines.forEach((l, i) => ctx.fillText(l, bx + padX, y + padY + lh * (i + 1) - 3));
      };

      const renderOne = (ctx, d, w, h, colors) => {
        const dp = precisionFor(d.a.price);
        if (d.type === "horizontal") {
          const y = candleRef.current?.priceToCoordinate(d.a.price);
          if (y == null) return;
          ctx.strokeStyle = `${colors.brand}CC`;
          ctx.lineWidth = 1.5;
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(w, y);
          ctx.stroke();
          const price = d.a.price.toLocaleString("en-US", {
            minimumFractionDigits: dp,
            maximumFractionDigits: dp,
          });
          labelBox(ctx, 6, y - 20, [price], colors.brand);
          return;
        }

        // Long/Short position: a profit zone (entry→target) and a loss zone
        // (entry→stop) drawn over a bar range, with the two levels, their moves
        // and the risk:reward ratio spelled out. A learning platform leans on
        // this — you plan the exit before the entry.
        if (d.type === "long" || d.type === "short") {
          const entry = d.a.price;
          let { stop, target } = d;
          if (stop == null || target == null) {
            // Still being dragged: derive a 1:1 box from the vertical drag.
            const hgt = Math.abs(d.b.price - entry) || Math.abs(entry) * 0.01;
            target = d.type === "long" ? entry + hgt : entry - hgt;
            stop = d.type === "long" ? entry - hgt : entry + hgt;
          }
          const ts = chart.timeScale();
          const xL = ts.logicalToCoordinate(d.a.logical);
          const xR = ts.logicalToCoordinate(d.b.logical);
          const yE = candleRef.current?.priceToCoordinate(entry);
          const yS = candleRef.current?.priceToCoordinate(stop);
          const yT = candleRef.current?.priceToCoordinate(target);
          if (xL == null || xR == null || yE == null || yS == null || yT == null) return;
          const x = Math.min(xL, xR);
          const bw = Math.abs(xR - xL) || 2;
          ctx.setLineDash([]);
          ctx.fillStyle = `${colors.gain}22`;
          ctx.fillRect(x, Math.min(yE, yT), bw, Math.abs(yT - yE));
          ctx.fillStyle = `${colors.loss}22`;
          ctx.fillRect(x, Math.min(yE, yS), bw, Math.abs(yS - yE));
          ctx.lineWidth = 1;
          ctx.strokeStyle = `${colors.gain}AA`;
          ctx.strokeRect(x, Math.min(yE, yT), bw, Math.abs(yT - yE));
          ctx.strokeStyle = `${colors.loss}AA`;
          ctx.strokeRect(x, Math.min(yE, yS), bw, Math.abs(yS - yE));
          ctx.strokeStyle = colors.brand;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(x, yE);
          ctx.lineTo(x + bw, yE);
          ctx.stroke();
          const risk = Math.abs(entry - stop);
          const rr = risk ? Math.abs(target - entry) / risk : 0;
          const pctT = entry ? ((target - entry) / entry) * 100 : 0;
          const pctS = entry ? ((stop - entry) / entry) * 100 : 0;
          const fmt = (v) =>
            v.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
          const pct = (p) => `${p >= 0 ? "+" : "−"}${Math.abs(p).toFixed(2)}%`;
          const lx = x + bw + 6;
          labelBox(ctx, lx, yT - 7, [`Target ${fmt(target)}  ${pct(pctT)}`], colors.gain);
          labelBox(ctx, lx, yS - 7, [`Stop ${fmt(stop)}  ${pct(pctS)}`], colors.loss);
          labelBox(ctx, lx, yE - 7, [`Entry ${fmt(entry)}`, `R:R  1 : ${rr.toFixed(2)}`], colors.brand);
          return;
        }

        const a = toPx(d.a);
        const b = toPx(d.b);
        if (!a || !b) return;

        if (d.type === "rect") {
          ctx.setLineDash([]);
          ctx.fillStyle = `${colors.brand}1F`;
          ctx.strokeStyle = `${colors.brand}CC`;
          ctx.lineWidth = 1.5;
          const x = Math.min(a.x, b.x);
          const y = Math.min(a.y, b.y);
          ctx.fillRect(x, y, Math.abs(b.x - a.x), Math.abs(b.y - a.y));
          ctx.strokeRect(x, y, Math.abs(b.x - a.x), Math.abs(b.y - a.y));
          return;
        }

        // The measure tool: an axis-aligned box, never a diagonal. Its height
        // reads the price move, its width the bars crossed — so the two
        // numbers that matter are the two the box spells out.
        if (d.type === "ruler") {
          const up = d.b.price >= d.a.price;
          const color = up ? colors.gain : colors.loss;
          const x = Math.min(a.x, b.x);
          const y = Math.min(a.y, b.y);
          const bw = Math.abs(b.x - a.x);
          const bh = Math.abs(b.y - a.y);
          ctx.setLineDash([4, 3]);
          ctx.fillStyle = `${color}22`;
          ctx.fillRect(x, y, bw, bh);
          ctx.strokeStyle = `${color}CC`;
          ctx.lineWidth = 1.5;
          ctx.strokeRect(x, y, bw, bh);
          ctx.setLineDash([]);
          const diff = d.b.price - d.a.price;
          const pct = d.a.price ? (diff / d.a.price) * 100 : 0;
          const bars = Math.round(d.b.logical - d.a.logical);
          labelBox(
            ctx,
            x + bw / 2,
            y + bh / 2 - 15,
            [
              `${up ? "+" : "−"}${Math.abs(diff).toFixed(dp)} (${up ? "+" : "−"}${Math.abs(pct).toFixed(2)}%)`,
              `${Math.abs(bars)} bar${Math.abs(bars) === 1 ? "" : "s"}`,
            ],
            color,
            "center",
          );
          return;
        }

        // trend, ray, arrow — all a straight line a→b, differing only at the end.
        const end = d.type === "ray" ? rayExit(a, b, w, h) : b;
        ctx.strokeStyle = `${colors.brand}CC`;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(end.x, end.y);
        ctx.stroke();
        if (d.type === "arrow") arrowhead(ctx, a, b, colors.brand);
      };

      const renderHandles = (ctx, d, colors) => {
        const pts = [];
        if (d.type === "horizontal") {
          const y = candleRef.current?.priceToCoordinate(d.a.price);
          if (y != null) pts.push({ x: overlay.clientWidth / 2, y });
        } else if (d.type === "long" || d.type === "short") {
          const xR = chart.timeScale().logicalToCoordinate(d.b.logical);
          const yT = candleRef.current?.priceToCoordinate(d.target);
          const yE = candleRef.current?.priceToCoordinate(d.a.price);
          const yS = candleRef.current?.priceToCoordinate(d.stop);
          for (const y of [yT, yE, yS]) {
            if (xR != null && y != null) pts.push({ x: xR, y });
          }
        } else {
          const a = toPx(d.a);
          const b = toPx(d.b);
          if (a) pts.push(a);
          if (b) pts.push(b);
        }
        ctx.setLineDash([]);
        for (const p of pts) {
          ctx.fillStyle = "#ffffff";
          ctx.strokeStyle = colors.brand;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.roundRect(p.x - HANDLE / 2, p.y - HANDLE / 2, HANDLE, HANDLE, 2);
          ctx.fill();
          ctx.stroke();
        }
      };

      const draw = () => {
        const canvas = overlayRef.current;
        if (!canvas || !chartRef.current || !candleRef.current) return;
        const ctx = canvas.getContext("2d");
        const dpr = window.devicePixelRatio || 1;
        const w = container.clientWidth;
        const h = container.clientHeight;
        if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
          canvas.width = Math.round(w * dpr);
          canvas.height = Math.round(h * dpr);
          canvas.style.width = `${w}px`;
          canvas.style.height = `${h}px`;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);
        const colors = palette();
        const edit = editRef.current;
        const items = drawingsRef.current.map((d) => (edit && edit.id === d.id ? edit : d));
        if (draftRef.current) items.push(draftRef.current);
        for (const d of items) renderOne(ctx, d, w, h, colors);
        const sel = items.find((d) => d.id != null && d.id === selectedRef.current);
        if (sel) renderHandles(ctx, sel, colors);
      };

      // Coalesce every redraw request into one animation frame.
      let frame = null;
      const requestDraw = () => {
        if (frame != null) return;
        frame = requestAnimationFrame(() => {
          frame = null;
          draw();
        });
      };
      requestDrawRef.current = requestDraw;

      // Topmost shape under the pixel, and which part of it: an endpoint
      // handle ('a'/'b'), the whole thing ('body'), or a horizontal line's
      // price ('price'). Walks newest-first so the shape drawn on top wins.
      const hitTest = (px) => {
        const list = drawingsRef.current;
        for (let i = list.length - 1; i >= 0; i -= 1) {
          const d = list[i];
          if (d.type === "horizontal") {
            const y = candleRef.current?.priceToCoordinate(d.a.price);
            if (y != null && Math.abs(px.y - y) <= EDGE) return { id: d.id, part: "price" };
            continue;
          }
          if (d.type === "long" || d.type === "short") {
            const ts = chart.timeScale();
            const xL = ts.logicalToCoordinate(d.a.logical);
            const xR = ts.logicalToCoordinate(d.b.logical);
            const yS = candleRef.current?.priceToCoordinate(d.stop);
            const yT = candleRef.current?.priceToCoordinate(d.target);
            if (xL == null || xR == null) continue;
            const left = Math.min(xL, xR);
            const right = Math.max(xL, xR);
            const inX = px.x >= left - EDGE && px.x <= right + EDGE;
            const top = Math.min(yT ?? Infinity, yS ?? Infinity);
            const bot = Math.max(yT ?? -Infinity, yS ?? -Infinity);
            if (Math.abs(px.x - right) <= HANDLE && px.y >= top - EDGE && px.y <= bot + EDGE)
              return { id: d.id, part: "right" };
            if (inX && yT != null && Math.abs(px.y - yT) <= EDGE) return { id: d.id, part: "target" };
            if (inX && yS != null && Math.abs(px.y - yS) <= EDGE) return { id: d.id, part: "stop" };
            if (inX && px.y >= top - EDGE && px.y <= bot + EDGE) return { id: d.id, part: "body" };
            continue;
          }
          const a = toPx(d.a);
          const b = toPx(d.b);
          if (!a || !b) continue;
          if (Math.hypot(px.x - a.x, px.y - a.y) <= HANDLE) return { id: d.id, part: "a" };
          if (Math.hypot(px.x - b.x, px.y - b.y) <= HANDLE) return { id: d.id, part: "b" };
          if (d.type === "rect" || d.type === "ruler") {
            const inX = px.x >= Math.min(a.x, b.x) - EDGE && px.x <= Math.max(a.x, b.x) + EDGE;
            const inY = px.y >= Math.min(a.y, b.y) - EDGE && px.y <= Math.max(a.y, b.y) + EDGE;
            if (inX && inY) return { id: d.id, part: "body" };
            continue;
          }
          const far = d.type === "ray" ? rayExit(a, b, container.clientWidth, container.clientHeight) : b;
          if (distToSegment(px, a, far) <= EDGE) return { id: d.id, part: "body" };
        }
        return null;
      };

      const cursorFor = (hit) => {
        if (!hit) return "default";
        if (hit.part === "a" || hit.part === "b") return "nwse-resize";
        if (hit.part === "price" || hit.part === "target" || hit.part === "stop") return "ns-resize";
        if (hit.part === "right") return "ew-resize";
        return "move";
      };

      // Hands the overlay back and forth: it swallows pointer events only while
      // a tool is armed, a shape is under the cursor, or an edit is in flight —
      // otherwise events fall through to the chart so pan and zoom keep working.
      const syncMode = () => {
        if (interactionRef.current) return;
        if (toolRef.current) {
          overlay.style.pointerEvents = "auto";
          overlay.style.cursor = "crosshair";
        } else {
          overlay.style.pointerEvents = "none";
          overlay.style.cursor = "default";
        }
      };
      syncModeRef.current = syncMode;

      const commit = (shape) => {
        setDrawings((prev) => [...prev, { ...shape, id: Date.now() + Math.random() }]);
        // Drop back to the cursor after one shape, the friendly default — the
        // user pans, zooms and tweaks far more often than they draw a new one.
        setTool(null);
      };

      const onDown = (event) => {
        const active = toolRef.current;
        overlay.setPointerCapture(event.pointerId);

        if (active) {
          event.preventDefault();
          const p = pointerData(event);
          if (!p) return;
          if (active === "horizontal") {
            commit({ type: active, a: p, b: p });
            return;
          }
          // A position tool drops a ready 1:1 box on a single tap — entry where
          // you clicked, stop and target an equal step either side — so the
          // common case needs no drag. The handles reshape it from there.
          if (active === "long" || active === "short") {
            const entry = p.price;
            const step = Math.abs(entry) * 0.01;
            const target = active === "long" ? entry + step : entry - step;
            const stop = active === "long" ? entry - step : entry + step;
            commit({
              type: active,
              a: { logical: p.logical, price: entry },
              b: { logical: p.logical + 20, price: entry },
              stop,
              target,
            });
            return;
          }
          draftRef.current = { type: active, a: p, b: p };
          requestDraw();
          return;
        }

        // Cursor mode: the overlay only has events here because a shape is
        // under the pointer. Select it and start moving or reshaping.
        const hit = hitTest(pointerPx(event));
        if (!hit) return;
        setSelectedId(hit.id);
        selectedRef.current = hit.id;
        const original = drawingsRef.current.find((d) => d.id === hit.id);
        interactionRef.current = { part: hit.part, start: pointerData(event), original };
        requestDraw();
      };

      const onMove = (event) => {
        if (draftRef.current) {
          const p = pointerData(event);
          if (p) draftRef.current.b = p;
          requestDraw();
          return;
        }

        const act = interactionRef.current;
        if (act && act.original) {
          const cur = pointerData(event);
          if (!cur) return;
          const o = act.original;
          let edit;
          if (o.type === "long" || o.type === "short") {
            if (act.part === "target") edit = { ...o, target: cur.price };
            else if (act.part === "stop") edit = { ...o, stop: cur.price };
            else if (act.part === "right") edit = { ...o, b: { ...o.b, logical: cur.logical } };
            else {
              const dl = cur.logical - act.start.logical;
              const dpr = cur.price - act.start.price;
              edit = {
                ...o,
                a: { logical: o.a.logical + dl, price: o.a.price + dpr },
                b: { logical: o.b.logical + dl, price: o.b.price + dpr },
                stop: o.stop + dpr,
                target: o.target + dpr,
              };
            }
          } else if (act.part === "a") edit = { ...o, a: cur };
          else if (act.part === "b") edit = { ...o, b: cur };
          else if (act.part === "price") edit = { ...o, a: { ...o.a, price: cur.price }, b: { ...o.b, price: cur.price } };
          else {
            const dl = cur.logical - act.start.logical;
            const dpr = cur.price - act.start.price;
            edit = {
              ...o,
              a: { logical: o.a.logical + dl, price: o.a.price + dpr },
              b: { logical: o.b.logical + dl, price: o.b.price + dpr },
            };
          }
          editRef.current = edit;
          requestDraw();
          return;
        }

        // Idle in cursor mode: track hover so the overlay grabs the shape under
        // the pointer and shows the right cursor, and releases otherwise.
        if (!toolRef.current) {
          const hit = hitTest(pointerPx(event));
          if (hit) overlay.style.cursor = cursorFor(hit);
          else overlay.style.pointerEvents = "none";
        }
      };

      const onUp = (event) => {
        if (draftRef.current) {
          const shape = draftRef.current;
          draftRef.current = null;
          const span = Math.abs(shape.b.logical - shape.a.logical) + Math.abs(shape.b.price - shape.a.price);
          if (span > 0) commit(shape);
          else requestDraw();
          return;
        }
        if (interactionRef.current && editRef.current) {
          const edited = editRef.current;
          setDrawings((prev) => prev.map((d) => (d.id === edited.id ? edited : d)));
        }
        interactionRef.current = null;
        editRef.current = null;
        syncMode();
        // Keep the overlay if the pointer is still resting on a shape.
        if (!toolRef.current && hitTest(pointerPx(event))) overlay.style.pointerEvents = "auto";
        requestDraw();
      };

      overlay.addEventListener("pointerdown", onDown);
      overlay.addEventListener("pointermove", onMove);
      overlay.addEventListener("pointerup", onUp);
      overlay.addEventListener("pointercancel", onUp);

      // In cursor mode the overlay is transparent to events until a shape is
      // under the pointer. This capture-phase watcher on the chart itself flips
      // it on at that moment, and a bare click on empty space clears any
      // selection — all without stealing pan or zoom.
      const onHostMove = (event) => {
        if (toolRef.current || interactionRef.current || draftRef.current) return;
        if (hitTest(pointerPx(event))) overlay.style.pointerEvents = "auto";
      };
      const onHostDown = (event) => {
        if (toolRef.current || interactionRef.current) return;
        if (!hitTest(pointerPx(event))) {
          setSelectedId(null);
          selectedRef.current = null;
          requestDraw();
        }
      };
      container.addEventListener("pointermove", onHostMove, true);
      container.addEventListener("pointerdown", onHostDown, true);

      const onKey = (event) => {
        if ((event.key === "Delete" || event.key === "Backspace") && selectedRef.current != null) {
          const id = selectedRef.current;
          setDrawings((prev) => prev.filter((d) => d.id !== id));
          setSelectedId(null);
          selectedRef.current = null;
        } else if (event.key === "Escape") {
          setTool(null);
          draftRef.current = null;
          setSelectedId(null);
          selectedRef.current = null;
          requestDraw();
        }
      };
      window.addEventListener("keydown", onKey);

      const onRange = () => requestDraw();
      chart.timeScale().subscribeVisibleLogicalRangeChange(onRange);
      chart.subscribeCrosshairMove(onRange);

      cleanups.push(() => {
        overlay.removeEventListener("pointerdown", onDown);
        overlay.removeEventListener("pointermove", onMove);
        overlay.removeEventListener("pointerup", onUp);
        overlay.removeEventListener("pointercancel", onUp);
        container.removeEventListener("pointermove", onHostMove, true);
        container.removeEventListener("pointerdown", onHostDown, true);
        window.removeEventListener("keydown", onKey);
        chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRange);
        chart.unsubscribeCrosshairMove(onRange);
        requestDrawRef.current = null;
        syncModeRef.current = null;
        if (frame != null) cancelAnimationFrame(frame);
      });
    }

    // autoSize widens the canvas when the container settles, but the bar
    // spacing chosen by an earlier fitContent survives that — which leaves the
    // series bunched to the left with dead space beside it. Re-fit on resize.
    const observer = new ResizeObserver(() => {
      fit();
      requestDrawRef.current?.();
    });
    observer.observe(container);

    return () => {
      observer.disconnect();
      cleanups.forEach((fn) => fn());
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onZoomRange);
      container.removeEventListener("dblclick", onDoubleClick);
      fitChartRef.current = null;
      candleRef.current = null;
      volumeRef.current = null;
      chartRef.current = null;
      entryLineRef.current = null;
      chart.remove();
    };
  }, [theme]);

  // Keep the handler-facing mirrors current, and repaint when they change.
  useEffect(() => {
    toolRef.current = tool;
    syncModeRef.current?.();
  }, [tool]);
  useEffect(() => {
    selectedRef.current = selectedId;
    requestDrawRef.current?.();
  }, [selectedId]);
  useEffect(() => {
    drawingsRef.current = drawings;
    requestDrawRef.current?.();
  }, [drawings]);

  // Expose the reset action and tell the host when it becomes relevant, so the
  // button can live beside the timeframe controls rather than over the chart.
  useEffect(() => {
    if (resetViewRef) resetViewRef.current = () => fitChartRef.current?.();
  }, [resetViewRef]);
  useEffect(() => {
    onZoomedChange?.(zoomed);
  }, [zoomed, onZoomedChange]);

  useEffect(() => {
    if (!candleRef.current || !data?.length) return;

    dataLenRef.current = data.length;
    const { gain, loss } = palette();

    // Set before the data, so the first paint of the axis already carries
    // enough decimals for this market rather than rounding it to nothing.
    const precision = precisionFor(data.at(-1)?.close);
    candleRef.current.applyOptions({
      priceFormat: { type: "price", precision, minMove: 1 / 10 ** precision },
    });

    candleRef.current.setData(data);

    if (volumeRef.current && data[0]?.volume != null) {
      volumeRef.current.setData(
        data.map((bar) => ({
          time: bar.time,
          value: bar.volume,
          // Tint each bar by whether that candle closed up, so volume reads
          // as buying or selling pressure at a glance.
          color: `${bar.close >= bar.open ? gain : loss}44`,
        })),
      );
    }

    // After the browser has laid the container out, so the fit uses the real
    // width rather than whatever it was mid-render.
    const frame = requestAnimationFrame(() => {
      fitChartRef.current?.();
      requestDrawRef.current?.();
    });
    return () => cancelAnimationFrame(frame);
  }, [data]);

  /**
   * The entry line: where this position was opened, drawn across the chart the
   * way every terminal draws it, so the candles can be read against your cost
   * rather than against nothing.
   *
   * The line itself carries no title — lightweight-charts renders that as a
   * hard-edged block in the line's own colour, which reads as a warning rather
   * than a readout. The tag below is HTML, so it can be styled like the rest
   * of the interface.
   */
  useEffect(() => {
    const series = candleRef.current;
    if (!series || entry == null) return;

    const tokens = getComputedStyle(document.documentElement);
    const neutral = tokens.getPropertyValue("--color-brand").trim() || "#F5A524";

    const priceLine = series.createPriceLine({
      // Neutral until a tick says which way the position is running: the line
      // marks where you got in, which is true before any P&L is known.
      price: entry,
      color: `${neutral}99`,
      lineWidth: 1,
      lineStyle: 2,
      axisLabelVisible: false,
      title: "",
    });

    entryLineRef.current = priceLine;

    return () => {
      // The series owns the line, so it only needs removing while the series
      // still exists — on unmount the whole chart goes with it.
      if (candleRef.current) candleRef.current.removePriceLine(priceLine);
      entryLineRef.current = null;
    };
  }, [entry, theme]);

  /** Recolour the line as the position moves between profit and loss. */
  useEffect(() => {
    const priceLine = entryLineRef.current;
    if (!priceLine || pnl == null) return;

    const { gain, loss } = palette();
    // Held at partial opacity: this is a reference, not the price action, and
    // a full-strength rule across the pane competes with the candles.
    priceLine.applyOptions({ color: `${pnl >= 0 ? gain : loss}99` });
  }, [pnl]);

  /**
   * Pin the tag to the line.
   *
   * Recomputed on every tick because the price scale rescales as the market
   * moves, which shifts where a fixed price sits in the pane. Deferred to a
   * frame so the measurement reads a laid-out canvas.
   */
  useEffect(() => {
    const series = candleRef.current;
    const chart = chartRef.current;
    if (!series || !chart || entry == null) return;

    const frame = requestAnimationFrame(() => {
      const y = series.priceToCoordinate(entry);
      setMarker(y == null ? null : { y, axis: chart.priceScale("right").width() });
    });

    return () => cancelAnimationFrame(frame);
  }, [entry, livePrice, data, theme]);

  /**
   * Klines are a snapshot; the market keeps moving. Every tick from the live
   * feed rewrites the newest candle — close follows the price, high and low
   * stretch to contain it — so the rightmost bar grows in real time the way it
   * does on a real terminal, instead of freezing at whatever the last REST
   * response happened to say.
   */
  useEffect(() => {
    const series = candleRef.current;
    const last = data?.at(-1);
    if (!series || !last || livePrice == null) return;

    series.update({
      time: last.time,
      open: last.open,
      high: Math.max(last.high, livePrice),
      low: Math.min(last.low, livePrice),
      close: livePrice,
    });
    // The newest candle moved, so the price scale may have rescaled — repaint
    // the drawings against the new mapping.
    requestDrawRef.current?.();
  }, [livePrice, data]);

  const up = pnl != null && pnl >= 0;
  const decimals = precisionFor(entry);
  const entryLabel = entry?.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });

  return (
    <div className="relative flex h-full w-full">
      {drawable && (
        // The tools live in their own section down the left — a flush, bordered
        // column that matches the panel's top header, rather than icons floating
        // over the price action.
        <div className="z-30 flex w-11 shrink-0 flex-col items-center gap-0.5 border-r border-line bg-panel pt-1 pb-2.5">
          {TOOLS.map(({ id, label, Icon }) => (
            <Hint key={label} label={label} side="right">
              <button
                type="button"
                aria-label={label}
                aria-pressed={tool === id}
                onClick={() => setTool(id)}
                className={`grid size-8 place-content-center rounded-lg transition-colors focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none ${
                  tool === id
                    ? "bg-brand text-ink"
                    : "text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
                }`}
              >
                <Icon className="size-4.5" strokeWidth={1.8} />
              </button>
            </Hint>
          ))}

          <div className="my-0.5 h-px w-5 bg-border/70" />

          <Hint label="Undo" side="right">
            <button
              type="button"
              aria-label="Undo last drawing"
              // aria-disabled, not disabled: a disabled button swallows hover,
              // and the label is what says what the dimmed icon is for.
              aria-disabled={!drawings.length}
              onClick={() => drawings.length && setDrawings((prev) => prev.slice(0, -1))}
              className="grid size-8 place-content-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none aria-disabled:opacity-40 aria-disabled:hover:bg-transparent aria-disabled:hover:text-muted-foreground"
            >
              <Undo2 className="size-4.5" strokeWidth={1.8} />
            </button>
          </Hint>
          <Hint label="Clear all" side="right">
            <button
              type="button"
              aria-label="Clear all drawings"
              aria-disabled={!drawings.length}
              onClick={() => {
                if (!drawings.length) return;
                setDrawings([]);
                setSelectedId(null);
              }}
              className="grid size-8 place-content-center rounded-lg text-muted-foreground transition-colors hover:bg-loss/15 hover:text-loss focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none aria-disabled:opacity-40 aria-disabled:hover:bg-transparent aria-disabled:hover:text-muted-foreground"
            >
              <Trash2 className="size-4.5" strokeWidth={1.8} />
            </button>
          </Hint>
        </div>
      )}

      <div className="relative h-full min-w-0 flex-1">
        <div ref={containerRef} className="h-full w-full" />

        {drawable && (
          <canvas ref={overlayRef} className="absolute inset-0 z-20" style={{ pointerEvents: "none" }} />
        )}

        {marker && pnl != null && (
          <div
            // Sits on the line and stops just short of the price axis, the way a
            // position tag does on a real terminal.
            className="pointer-events-none absolute z-10 -translate-y-1/2"
            style={{ top: marker.y, right: marker.axis + 6 }}
          >
          <div
            className={`flex items-center gap-2 rounded-md border py-1 pr-2 pl-1.5 text-[11px] whitespace-nowrap backdrop-blur-sm ${
              up
                ? "border-gain/40 bg-gain/15 text-gain"
                : "border-loss/40 bg-loss/15 text-loss"
            }`}
          >
            <span
              className={`rounded-sm px-1.5 py-px text-[9px] font-bold tracking-wide ${
                up ? "bg-gain/25" : "bg-loss/25"
              }`}
            >
              {quantity < 0 ? "SHORT" : "LONG"}
            </span>
            <span className="tabular text-foreground/70">{entryLabel}</span>
            <span className="tabular font-semibold">
              {up ? "+" : "−"}$
              {Math.abs(pnl).toLocaleString("en-US", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}
            </span>
            <span className="tabular opacity-80">
              {up ? "+" : "−"}
              {Math.abs(pnlPct).toFixed(2)}%
            </span>
          </div>
          </div>
        )}
      </div>
    </div>
  );
}
