# Orbit — feature backlog

**Scope is locked — nothing else will be added beyond what is listed.**
Build one at a time; discuss each design before implementing.

| # | Feature group | Status |
|---|---------------|--------|
| 7 | Portfolio analytics | Done (`/performance`, derived from the ledger). The trading journal was dropped and its table removed. |
| 9 | Risk dashboard | Dropped — risk shows inline on the Trade ticket. |
| 6 | Watchlists · alerts · notifications | Dropped. |
| 8 | Order book · market depth | Done (`/api/markets/:symbol/depth` + Order book panel on Trade) |

## Testing
Playwright E2E lives in `frontend/e2e` — run `npm run e2e` from `frontend/` with the
API up on :8080. `public` (signed-out + public API) and `app` (signed-in screens on a
seeded session with private endpoints mocked) need no account; `live` does a real
Supabase login and runs only when `E2E_EMAIL` / `E2E_PASSWORD` are set.
Not yet wired into CI (needs the API + exchange access on the runner).
