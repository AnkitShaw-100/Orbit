import { useMemo, useState } from "react";
import { Plus, Pencil, Trash2, TrendingUp, Trophy, Percent, Activity, NotebookPen } from "lucide-react";
import CoinCell from "@/components/app/CoinCell";
import { Panel, StatCard } from "@/components/app/Panel";
import { Failed, Loading } from "@/components/app/QueryState";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  useAnalytics,
  useJournal,
  useCreateJournalEntry,
  useUpdateJournalEntry,
  useDeleteJournalEntry,
} from "@/hooks/useOrbit";
import { formatUsd, signedUsd } from "@/lib/format";

const WHEN = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

/** Cumulative realized-P&L curve. Zero-baselined, coloured by where it ends. */
function PnlCurve({ values }) {
  const w = 720;
  const h = 200;
  const pad = 10;

  if (values.length < 2) {
    return (
      <div className="grid h-40 place-content-center text-sm text-muted-foreground">
        Close a few trades and your realized-P&L curve builds here.
      </div>
    );
  }

  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const range = max - min || 1;
  const xAt = (i) => pad + (i / (values.length - 1)) * (w - 2 * pad);
  const yAt = (v) => pad + (1 - (v - min) / range) * (h - 2 * pad);

  const line = values.map((v, i) => `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(" ");
  const last = values[values.length - 1];
  const up = last >= 0;
  const color = up ? "var(--color-gain)" : "var(--color-loss)";
  const zeroY = yAt(0);
  const area = `${xAt(0).toFixed(1)},${zeroY.toFixed(1)} ${line} ${xAt(values.length - 1).toFixed(1)},${zeroY.toFixed(1)}`;

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-48 w-full" preserveAspectRatio="none">
      <defs>
        <linearGradient id="pnlfill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.22" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {/* zero line */}
      <line
        x1={pad}
        x2={w - pad}
        y1={zeroY}
        y2={zeroY}
        stroke="var(--color-line)"
        strokeWidth="1"
        strokeDasharray="4 4"
      />
      <polygon points={area} fill="url(#pnlfill)" />
      <polyline
        points={line}
        fill="none"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Tag({ children }) {
  return (
    <span className="rounded-full bg-foreground/8 px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
      #{children}
    </span>
  );
}

/** Add or edit a journal note. */
function JournalDialog({ entry, onClose, onSave, pending }) {
  const editing = entry && entry.id;
  const [note, setNote] = useState(entry?.note ?? "");
  const [symbol, setSymbol] = useState(entry?.symbol ?? "");
  const [tags, setTags] = useState((entry?.tags ?? []).join(", "));

  const submit = () => {
    const parsedTags = tags
      .split(/[,\s]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    onSave({
      note: note.trim(),
      symbol: symbol.trim() || null,
      tags: parsedTags,
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>{editing ? "Edit note" : "New journal note"}</DialogTitle>
        <DialogDescription>
          Write down what you saw and why you traded — the review is where the
          learning happens.
        </DialogDescription>

        <label className="block">
          <span className="font-mono text-[10px] tracking-[0.14em] text-faint uppercase">Note</span>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={4}
            autoFocus
            placeholder="What was the setup? What would you do differently?"
            className="mt-1 w-full resize-y rounded-lg border border-line bg-panel-2 px-3 py-2 text-sm text-foreground focus:border-brand/50 focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none"
          />
        </label>

        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="font-mono text-[10px] tracking-[0.14em] text-faint uppercase">
              Symbol (optional)
            </span>
            <input
              value={symbol}
              onChange={(e) => setSymbol(e.target.value.toUpperCase())}
              placeholder="BTCUSDT"
              className="mt-1 w-full rounded-lg border border-line bg-panel-2 px-3 py-2 text-sm text-foreground uppercase focus:border-brand/50 focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none"
            />
          </label>
          <label className="block">
            <span className="font-mono text-[10px] tracking-[0.14em] text-faint uppercase">
              Tags (optional)
            </span>
            <input
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              placeholder="breakout, fomo"
              className="mt-1 w-full rounded-lg border border-line bg-panel-2 px-3 py-2 text-sm text-foreground focus:border-brand/50 focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none"
            />
          </label>
        </div>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-full border border-line px-4 py-1.5 text-[12px] text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={!note.trim() || pending}
            className="rounded-full bg-brand px-4 py-1.5 text-[12px] font-semibold text-ink transition-colors hover:brightness-110 focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
          >
            {pending ? "Saving…" : editing ? "Save" : "Add note"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default function Performance() {
  const analytics = useAnalytics();
  const journal = useJournal();
  const createEntry = useCreateJournalEntry();
  const updateEntry = useUpdateJournalEntry();
  const deleteEntry = useDeleteJournalEntry();

  // null = closed; "new" = adding; an entry object = editing it.
  const [dialog, setDialog] = useState(null);

  const curveValues = useMemo(
    () => (analytics.data?.curve ?? []).map((p) => Number(p.cumRealized)),
    [analytics.data],
  );

  if (analytics.isPending) return <Loading label="Loading performance" />;
  if (analytics.isError) return <Failed onRetry={analytics.refetch} />;

  const a = analytics.data;
  const totalPnl = Number(a.totalRealizedPnl);
  const bySymbol = a.bySymbol ?? [];
  const maxSymbol = Math.max(1, ...bySymbol.map((s) => Math.abs(Number(s.realizedPnl))));
  const entries = journal.data?.entries ?? [];

  const saveDialog = (payload) => {
    const mutation = dialog?.id ? updateEntry : createEntry;
    const args = dialog?.id ? { id: dialog.id, ...payload } : payload;
    mutation.mutate(args, { onSuccess: () => setDialog(null) });
  };

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <header>
        <h1 className="font-display text-2xl font-bold tracking-[-0.03em] text-foreground">
          Performance
        </h1>
        <p className="mt-1 max-w-xl text-sm text-muted-foreground">
          What you've actually booked — realized across your closed trades. Open
          positions' unrealized P&amp;L lives on the dashboard; this is the record.
        </p>
      </header>

      {/* Headline metrics. */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Realized P&L"
          value={signedUsd(totalPnl)}
          hint={`${a.closedTrades} closed trade${a.closedTrades === 1 ? "" : "s"}`}
          tone={totalPnl >= 0 ? "gain" : "loss"}
          accent={totalPnl >= 0 ? "mint" : "ember"}
          icon={TrendingUp}
        />
        <StatCard
          label="Win rate"
          value={a.winRate != null ? `${a.winRate}%` : "—"}
          hint={a.winRate != null ? `${a.wins}W · ${a.losses}L` : "No closed trades yet"}
          accent="sky"
          icon={Percent}
        />
        <StatCard
          label="Profit factor"
          value={a.profitFactor ?? "—"}
          hint="gross profit ÷ gross loss"
          accent="iris"
          icon={Activity}
        />
        <StatCard
          label="Best / worst"
          value={a.bestTrade ? signedUsd(Number(a.bestTrade.pnl)) : "—"}
          hint={a.worstTrade ? `worst ${signedUsd(Number(a.worstTrade.pnl))}` : "—"}
          tone={a.bestTrade ? "gain" : "neutral"}
          accent="mint"
          icon={Trophy}
        />
      </div>

      {/* Curve + averages. */}
      <div className="grid gap-4 xl:grid-cols-[2fr_1fr]">
        <Panel title="Realized P&L over time">
          <div className="p-4 sm:p-5">
            <PnlCurve values={curveValues} />
          </div>
        </Panel>
        <Panel title="Averages">
          <div className="divide-y divide-line">
            <Row label="Avg win" value={signedUsd(Number(a.avgWin))} tone="text-gain" />
            <Row label="Avg loss" value={signedUsd(-Number(a.avgLoss))} tone="text-loss" />
            <Row label="Gross profit" value={formatUsd(Number(a.grossProfit))} tone="text-gain" />
            <Row label="Gross loss" value={formatUsd(Number(a.grossLoss))} tone="text-loss" />
            <Row label="Total fills" value={String(a.totalFills)} />
          </div>
        </Panel>
      </div>

      {/* P&L by symbol. */}
      <Panel title="P&L by symbol" bodyClassName="p-0">
        {bySymbol.length === 0 ? (
          <p className="px-5 py-8 text-center text-sm text-muted-foreground sm:px-6">
            No realized trades yet.
          </p>
        ) : (
          <ul className="divide-y divide-line">
            {bySymbol.map((s) => {
              const pnl = Number(s.realizedPnl);
              const width = (Math.abs(pnl) / maxSymbol) * 100;
              return (
                <li key={s.symbol} className="flex items-center gap-4 px-5 py-3 sm:px-6">
                  <div className="w-40 shrink-0">
                    <CoinCell symbol={s.symbol} size="sm" sub={`${s.trades} trade${s.trades === 1 ? "" : "s"} · ${s.winRate}% win`} />
                  </div>
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <div className="h-2 flex-1 overflow-hidden rounded-full bg-foreground/8">
                      <div
                        className={`h-full ${pnl >= 0 ? "bg-gain" : "bg-loss"}`}
                        style={{ width: `${width}%` }}
                      />
                    </div>
                    <span
                      className={`tabular w-24 shrink-0 text-right text-sm font-medium ${
                        pnl >= 0 ? "text-gain" : "text-loss"
                      }`}
                    >
                      {signedUsd(pnl)}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      {/* Journal. */}
      <Panel
        title="Trading journal"
        bodyClassName="p-0"
        action={
          <button
            type="button"
            onClick={() => setDialog("new")}
            className="inline-flex items-center gap-1.5 rounded-full bg-brand px-3 py-1.5 text-[12px] font-semibold text-ink transition-colors hover:brightness-110 focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none"
          >
            <Plus className="size-3.5" /> New note
          </button>
        }
      >
        {entries.length === 0 ? (
          <div className="grid place-content-center gap-2 px-5 py-10 text-center sm:px-6">
            <NotebookPen className="mx-auto size-6 text-faint" />
            <p className="text-sm text-muted-foreground">
              No notes yet. Journaling your trades is how a paper account turns into
              real skill.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-line">
            {entries.map((e) => (
              <li key={e.id} className="px-5 py-4 sm:px-6">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      {e.symbol && (
                        <span className="rounded-sm bg-foreground/8 px-1.5 py-px text-[10px] font-bold tracking-wide text-foreground">
                          {e.symbol}
                        </span>
                      )}
                      <span className="tabular text-[11px] text-faint">
                        {WHEN.format(new Date(e.createdAt))}
                      </span>
                    </div>
                    <p className="mt-1.5 text-sm whitespace-pre-wrap text-foreground">{e.note}</p>
                    {e.tags?.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {e.tags.map((t) => (
                          <Tag key={t}>{t}</Tag>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setDialog(e)}
                      aria-label="Edit note"
                      className="grid size-7 place-content-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none"
                    >
                      <Pencil className="size-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteEntry.mutate(e.id)}
                      aria-label="Delete note"
                      className="grid size-7 place-content-center rounded-full text-muted-foreground transition-colors hover:bg-loss/10 hover:text-loss focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {dialog && (
        <JournalDialog
          entry={dialog === "new" ? null : dialog}
          onClose={() => setDialog(null)}
          onSave={saveDialog}
          pending={createEntry.isPending || updateEntry.isPending}
        />
      )}
    </div>
  );
}

function Row({ label, value, tone = "text-foreground" }) {
  return (
    <div className="flex items-center justify-between px-5 py-3 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className={`tabular font-medium ${tone}`}>{value}</span>
    </div>
  );
}
