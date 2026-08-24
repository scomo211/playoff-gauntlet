# Auction System Runbook & Lessons Learned

## Overview

This document captures issues encountered during the 2026 salary cap auction and fixes applied. Use this as a reference before running the auction next year.

---

## Critical Issues & Fixes

### 1. Roster Count Using Wrong Data Source

**Problem:** The system was counting roster slots from `salarycap_rosters` table, which had stale entries (players with no active contracts). This caused:
- Owners incorrectly told their roster was full
- Full rosters not being skipped for nominations

**Root Cause:** The `salarycap_rosters` table is not the source of truth. Active contracts are.

**Fix Applied:** Changed all roster counting queries to use:
```sql
SELECT * FROM salarycap_contracts
WHERE owner_id = ? AND contract_status = 'active'
```

**Files affected:**
- `api/auction-bid.ts`
- `api/auction-nominate.ts`
- `api/auction-close.ts`

**Prevention:** Always use `salarycap_contracts` with `contract_status = 'active'` as the source of truth for roster counts.

---

### 2. Max Bid Calculation Missing Components

**Problem:** Max bid showed incorrect values (e.g., -$27 when it should be $5).

**Root Cause:** The cap calculation was missing:
- `bonus_cap` (extra cap from trades)
- `dead_cap` (cap penalty from cut players)

**Correct Formula:**
```
availableCap = BASE_CAP (400) + bonusCap - totalSalaries - deadCap
maxBid = availableCap - (rosterSlotsRemaining - 1)
```

**Files affected:**
- `api/auction-bid.ts`
- `api/auction-nominate.ts`

**Prevention:** Always include bonus_cap and dead_cap in cap calculations.

---

### 3. Auction Wins Not Creating Contracts

**Problem:** Players won at auction had no contracts created, causing roster counts to be wrong.

**Root Cause:** When a player already had an expired contract (from a previous owner), the `INSERT` failed due to unique constraint on `player_id`. The error was silently ignored.

**Fix Applied:** In `auction-close.ts`, check for existing contract first:
```typescript
const { data: existingContract } = await supabase
  .from('salarycap_contracts')
  .select('id')
  .eq('player_id', player_id)
  .single()

if (existingContract) {
  // UPDATE existing contract with new owner
  await supabase.from('salarycap_contracts').update({
    owner_id: winner_id,
    salary: winning_bid,
    contract_status: 'active',
    // ... other fields
  }).eq('id', existingContract.id)
} else {
  // INSERT new contract
  await supabase.from('salarycap_contracts').insert({...})
}
```

**Prevention:** Always handle the case where a player may have an expired contract from a previous season.

---

### 4. Speed Mode for End of Draft

**Problem:** The last portion of the draft (filling remaining roster spots) took too long with full bidding timers.

**Solution Implemented:** Added "speed mode" where nominations instantly win for $1:
- No bidding period
- No timer
- Player immediately added to nominator's roster
- 3-second celebration, then next pick

**Files affected:**
- `api/auction-nominate.ts` - Modified to create item as 'sold' immediately
- `src/pages/salarycap/Auction.tsx` - Removed bid buttons, simplified to "Pick Player"

**Recommendation:** Build speed mode toggle into admin panel for next year.

---

## Manual Intervention Scripts

### Check Specific Owner's Roster
```bash
npx tsx scripts/check-nick-meyer.ts
```
Compares active contracts vs auction wins to find missing contracts.

### Audit All Rosters
```bash
npx tsx scripts/audit-rosters.ts
```
Lists all owners with their active contract counts. Expected: 24/24 for each owner.

### Fix Missing Contract
When an auction win didn't create a contract:
```typescript
// Find existing expired contract for player
const { data: existingContract } = await supabase
  .from('salarycap_contracts')
  .select('id')
  .eq('player_id', player_id)
  .single()

// Update it with new owner, active status, and winning bid
await supabase.from('salarycap_contracts').update({
  owner_id: winner_id,
  salary: winning_bid,
  contract_status: 'active',
  years_total: 1,
  years_remaining: 1,
  acquisition_type: 'auction',
  acquisition_year: new Date().getFullYear(),
}).eq('id', existingContract.id)
```

---

## Pre-Auction Checklist

### Database Preparation
- [ ] Verify all players have correct `contract_status` ('active', 'expired', or null)
- [ ] Clean up or deprecate `salarycap_rosters` table
- [ ] Verify `salarycap_bonus_cap` entries are correct for all owners
- [ ] Verify `salarycap_dead_cap` entries are correct for all owners
- [ ] Run `npx tsx scripts/audit-rosters.ts` to confirm starting counts

### Code Verification
- [ ] Confirm roster counting uses `salarycap_contracts WHERE contract_status = 'active'`
- [ ] Confirm max bid calculation includes bonus_cap and dead_cap
- [ ] Confirm auction-close.ts handles existing contracts (UPDATE vs INSERT)
- [ ] Test pause functionality blocks bids, nominations, and auto-close

### Admin Features to Build
- [ ] Speed mode toggle in admin panel
- [ ] "Undo last auction" button
- [ ] "Reassign player to different owner" admin tool
- [ ] Real-time roster count display in admin dashboard
- [ ] "Advance nominator" button (skip current owner)

---

## Architecture Notes

### Source of Truth
| Data | Source |
|------|--------|
| Roster composition | `salarycap_contracts WHERE contract_status = 'active'` |
| Auction results | `salarycap_auction_results` |
| Available players | Players NOT in `auction_results` for current auction |
| Cap spent | SUM of salaries from active contracts |

### Tables to Deprecate
- `salarycap_rosters` - Redundant with contracts table, caused confusion during 2026 auction

### Key Constraints
```
salarycap_contracts.player_id - UNIQUE (one contract per player)
salarycap_owners (1) → (many) salarycap_contracts
salarycap_players (1) → (1) salarycap_contracts
salarycap_auction (1) → (many) salarycap_auction_results
```

---

## Key Files Reference

| File | Purpose |
|------|---------|
| `api/auction-bid.ts` | Handle bid placement, validate max bid |
| `api/auction-nominate.ts` | Handle player nomination, start auction item |
| `api/auction-close.ts` | Close auction item, create/update contract |
| `api/auction-bot-tick.ts` | Auto-nominate for bot owners |
| `src/hooks/useAuction.ts` | Real-time auction state hook |
| `src/pages/salarycap/Auction.tsx` | Main auction UI |
| `src/pages/admin/salarycap/` | Admin controls |
| `scripts/audit-rosters.ts` | Verify all roster counts |

---

## Timer Settings (2026)

| Setting | Value | Notes |
|---------|-------|-------|
| Initial timer | 20 seconds | Main bidding window |
| After 50 nominations | 12 seconds | Speeds up late draft |
| Reset threshold | 8 seconds | If bid placed under this, reset |
| Reset to | 8 seconds | Timer resets to this value |
| Celebration | 3-10 seconds | Shows winner before next item |

---

## Lessons for Next Year

1. **Test roster counting thoroughly** before auction starts
2. **Run audit script** during auction if anything seems off
3. **Have speed mode ready** as a toggle, not a code change
4. **Admin tools save time** - build undo/reassign buttons ahead of time
5. **Bonus cap and dead cap** must be in every cap calculation
6. **Existing contracts** must be handled with UPDATE, not just INSERT
