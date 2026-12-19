# Orbit — feature backlog

**Scope is locked to these four groups — nothing else will be added beyond them.**
Build one at a time; discuss each design before implementing.

| # | Feature group | Priority | Status |
|---|---------------|----------|--------|
| 6 | Watchlists · price alerts · volume alerts | High | Not started |
| 7 | Portfolio analytics · trading journal · performance reports | High | Done (analytics derived from ledger + journal table + /performance page) |
| 8 | Market depth · order book · liquidity visualization | Medium | Not started |
| 9 | Margin requirements · exposure limits · risk dashboard | — | v1 done (read-only dashboard + soft warnings); hard exposure limits deferred |

## Recommended order (value ÷ effort, learning-platform fit)
1. **#7** — highest value; most data already exists.
2. **#6** — engagement + a reusable in-app notification system.
3. **#9** — cheapest; extends the SL/TP risk work. Backend `risk.service.js` drafted.
4. **#8** — last; most effort for visualization-only, lowest learning payoff.

## After the features
- **Playwright end-to-end tests** for the real frontend flows (set up in `frontend/`).

## Notes
- Keep the "one step at a time" rule: pick one group, design it, build it, then move on.
- #9 v1 agreed: read-only risk dashboard + soft warnings (no hard order blocking), on a new `/risk` page.
