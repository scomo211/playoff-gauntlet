# League Ops Log

Running record of commissioner work sessions: what changed, what was decided, and what's next.
**Start here when picking the thread back up.** Newest session on top.

---

## 2026-12-03 — Phases, contract fixes, Sleeper sync rebuild, security lockdown

League state at end of session: **2026 season, `in_season` phase**, rosters match Sleeper exactly
(all 80 Sleeper transactions through Dec 4 applied).

### What we did

| # | Work | Where |
|---|------|-------|
| 1 | **Fixed contract years.** 111 pre-2026 auction contracts were one year short (showed zero bubbles). Recomputed `years_remaining = acquisition_year + years_total − current_season`. | `scripts/fix-years-remaining.ts`, backup in `snapshots/` |
| 2 | **League phases made real.** `offseason → pre_draft → auction → post_draft → in_season`, each with feature rules. Database trigger enforces them: owners can only set contract lengths in `post_draft` (current-season auction contracts, 1–3 yrs or 5 for rookies) and offseason decisions only in `offseason`. Phase changes are logged. | PR #1 · `src/lib/leaguePhases.ts`, `supabase/migrations/add_phase_enforcement.sql`, `supabase/tests/phase_lock_test.sql` |
| 3 | **Locked 2026 lengths, moved to `in_season`.** Final split: 1yr 120, 2yr 11, 3yr 12, 5yr 20. | Admin → Salary Cap |
| 4 | **Old Sleeper sync disabled** (wrong dead cap, deleted data, pointed at the 2025 league, no auth). | PR #2 |
| 5 | **Sleeper league ID fixed** to the 2026 league `1389372189257527296` (was still 2025's). | `salarycap_settings.sleeper_league_id` |
| 6 | **Sleeper sync rebuilt** around league rules (see Decisions). Admin panel: *Check Sleeper → review → enter bonus cap → Apply*. CLI alternative: `npx tsx scripts/sleeper-sync.ts [--apply bonus.json]`. | PR #3 · `api/_lib/sleeperSync.ts`, `api/sleeper-sync.ts`, `src/components/admin/SleeperSyncPanel.tsx` |
| 7 | **2026 catch-up applied:** 23 trade moves, 69 drops, 66 pickups, 12 bonus cap rows, $29 of 2027+ dead cap. | `scripts/sleeper-bonus-cap-2026.json`, backup `snapshots/before-sleeper-catchup-*.json` |
| 8 | **Security lockdown.** `salarycap-import`, `salarycap-finalize`, `sleeper-sync` and all 8 `auction-*` endpoints now require a signed-in admin (bid/nominate: the owner or an admin). Retired the "wipe and re-import" actions (`fetch-sleeper`, `import-contracts`, `sync-contracts`) and their buttons. | PRs #3, #4 · `api/_lib/adminAuth.ts` |
| 9 | **My Team page:** FA badge on pickups; one Dead Cap table and one Bonus Cap table, each with a column per season 2026–2030. | PR #5 · `src/components/salarycap/CapByYearTables.tsx` |
| 10 | **Trade deadline banner** with live countdown on every league page (Sun Dec 6 2026, 1:00 PM ET). | PR #5 · `TRADE_DEADLINE` in `src/components/salarycap/TradeDeadlineBanner.tsx` |
| 11 | **Data cleanup:** Hollywood Brown fake player (`fp_289`) merged into real Marquise Brown (`5848`) and deleted. | backup `snapshots/hollywood-brown-cleanup-*.json` |

### Decisions (league rules as implemented)

- **Contract truth = draft year + length + salary.** A contract drafted in Y for N years covers Y … Y+N−1. Bubbles = seasons left including the current one. The Google Sheet's year columns are not authoritative.
- **Offseason FA signings** (e.g. Jared Goff) are 1 year / $5.
- **In-season drops:** 40% of salary (rounded up) per season as dead cap, **only for seasons after the current one**. Stored in `salarycap_deferred_dead_cap`; never counts against the current season's cap. Example: a 2026 drop of a contract running through 2029 → dead cap 2027, 2028, 2029.
- **In-season pickups (waiver/FA)** cost nothing: $0, 0 years, `acquisition_type = 'free_agent'`, shown with an FA badge and zero bubbles. In the offseason owners decide whether to keep them at 1 year / $5.
- **Trades:** contracts move to the new team unchanged.
- **Bonus cap** is agreed in the Sleeper league chat and entered by the commissioner per trade, as matching −/+ rows. **It can never affect the current season** — "this year and next" in chat means the next two seasons (2027 and 2028 this season).
- **2026 bonus cap entered** (payer → receiver):
  - Nov 4 Tim → Nick Meyer: $3 '27, $3 '28
  - Nov 16 Brad → Tim (Herbert): $3 '27
  - Nov 20 Corey & Rob → Tim: $1 '27, $1 '28
  - Nov 25 Tyler → Johnny (Allen, Walker): $12 '27, $10 '28
  - Nov 25 Tim → Johnny (London): $4 '27, $4 '28
  - Dec 3 Zach ↔ Tim: none
  - Dec 4 Tim → Nick Meyer: $1 '27, $1 '28
- **Commissioner ruling — Mims:** Brad's 2026 Week 3 Sleeper drop of *Denzel* Mims releases his *Marvin* Mims contract ($7, through 2027) → $3 dead cap in 2027. Recorded in `DROP_OVERRIDES` in `api/_lib/sleeperSync.ts`.
- **App contracts are the source of truth.** Nothing re-imports from the Google Sheet or wipes tables any more; Sleeper moves only come in through the sync.

### Next steps

**Now**
- [ ] **Rotate the Supabase service-role key.** It was committed to the public repo in `.claude/settings.local.json` (commit `a72ea2f`). Supabase → Project Settings → API → generate new key → update Vercel env var `SUPABASE_SERVICE_ROLE_KEY` (redeploy) and local `.env`. Several untracked local scripts also contain the old key (`scripts/run-migration.ts`, `check-contract-*.ts`, `preview-reminder-email.ts`, `send-contract-reminder-all.ts`) — switch them to read from `.env`, never commit them.
- [ ] **Over-cap teams for 2026** (as of Dec 3): Tim Meyers **−$229**, Tyler Bulger **−$35**, Josh Sacks $0. Commissioner to decide whether in-season overages are allowed / need fixing.

**After the trade deadline (Sun Dec 6, 1 PM ET)**
- [ ] Admin → Salary Cap → **Check Sleeper**, enter bonus cap from chat for any last trades, **Apply**.

**Soon**
- [ ] Review older bonus cap rows (pre-sync, from the sheet) marked `trade_year 2027` that also carry 2026 amounts (e.g. Tim → Josh Sacks −$20/−$20). Confirm or correct before owners plan 2027.
- [ ] Test an auction end to end with the new sign-in checks before the 2027 draft (bids, nominations, bots).
- [ ] Update `scripts/fix-years-remaining.ts` to skip `years_total = 0` (FA pickups) if it's ever re-run.

**Offseason rollover (spring 2027)**
- [ ] Move `salarycap_deferred_dead_cap` rows into `salarycap_dead_cap` for the new season (not built yet).
- [ ] Point `salarycap_settings.sleeper_league_id` at the 2027 Sleeper league (new ID every season).
- [ ] Set the 2027 `TRADE_DEADLINE`.
- [ ] Owners decide on in-season FA pickups: keep at 1 year / $5 or release.
- [ ] Bonus cap: the `amount_2026` column becomes history; `CapByYearTables` and `useBonusCap` read `amount_<year>` columns through 2030 — add columns if deals go past 2030.

### Handy commands

```bash
npx tsx scripts/sleeper-sync.ts                       # preview Sleeper moves, writes nothing
npx tsx scripts/sleeper-sync.ts --apply bonus.json    # apply with bonus cap entries
npx tsx scripts/audit-rosters.ts                      # roster counts per owner
```
