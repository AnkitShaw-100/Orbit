# Orbit — feature backlog

**Scope is locked — nothing else will be added beyond what is listed.**
Build one at a time; discuss each design before implementing.

| # | Feature group | Priority | Status |
|---|---------------|----------|--------|
| 6 | Watchlists · price alerts · volume alerts | High | Not started |
| 7 | Portfolio analytics · trading journal · performance reports | High | Done (analytics derived from ledger + journal table + /performance page) |
| 8 | Market depth · order book · liquidity visualization | Medium | Not started |
| 9 | ~~Margin requirements · exposure limits · risk dashboard~~ | — | **Dropped** — read-only `/risk` page removed; risk lives inline on the Trade ticket (short over-exposure warning). Real platforms don't carry a standalone risk page, and with 1× leverage only shorts carry liquidation risk. |

## Recommended order (value ÷ effort, learning-platform fit)
1. **#7** — highest value; most data already exists. *(Done)*
2. **#6** — engagement + a reusable in-app notification system.
3. **#8** — last; most effort for visualization-only, lowest learning payoff.

## After the features
- **Playwright end-to-end tests** for the real frontend flows (set up in `frontend/`).

## Notes
- Keep the "one step at a time" rule: pick one group, design it, build it, then move on.
- #9 was built as a read-only `/risk` dashboard, then dropped as redundant: the only
  meaningful risk (short over-exposure) is already surfaced inline on the Trade ticket.
