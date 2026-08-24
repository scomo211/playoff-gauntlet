# Claude Code Context

## Project Overview
Playoff Gauntlet - A fantasy football salary cap league management application with auction draft functionality.

## Key Architecture Decisions

### Source of Truth for Rosters
**ALWAYS** use `salarycap_contracts WHERE contract_status = 'active'` for roster counts.
Do NOT use the `salarycap_rosters` table - it contains stale data.

### Cap Calculation Formula
```
availableCap = BASE_CAP (400) + bonusCap - totalSalaries - deadCap
maxBid = availableCap - (rosterSlotsRemaining - 1)
```
- `bonusCap` comes from `salarycap_bonus_cap` table
- `deadCap` comes from `salarycap_dead_cap` table
- Must reserve $1 per remaining roster slot

### Contract Handling
Players may have expired contracts from previous seasons. When creating a new contract:
1. First check if contract exists for that player_id
2. If exists: UPDATE the existing row
3. If not: INSERT new row

The `player_id` column has a UNIQUE constraint.

## Auction System Files

| File | Purpose |
|------|---------|
| `api/auction-bid.ts` | Bid placement & validation |
| `api/auction-nominate.ts` | Player nomination |
| `api/auction-close.ts` | Close item & create contract |
| `api/auction-bot-tick.ts` | Auto-nominate for bots |
| `src/hooks/useAuction.ts` | Real-time state |
| `src/pages/salarycap/Auction.tsx` | Main UI |

## Useful Scripts

```bash
# Audit all rosters (should show 24/24 for each owner)
npx tsx scripts/audit-rosters.ts

# Check specific owner for missing contracts
npx tsx scripts/check-nick-meyer.ts
```

## Database Tables

### Primary Tables
- `salarycap_owners` - League members
- `salarycap_players` - NFL players
- `salarycap_contracts` - Player contracts (SOURCE OF TRUTH for rosters)
- `salarycap_auction` - Auction state
- `salarycap_auction_results` - Completed auction wins

### Cap Modifier Tables
- `salarycap_bonus_cap` - Extra cap from trades (adds to cap)
- `salarycap_dead_cap` - Cap penalty from cuts (subtracts from cap)

### Deprecated
- `salarycap_rosters` - DO NOT USE for roster counts

## See Also
- `docs/AUCTION-RUNBOOK.md` - Detailed auction system documentation and lessons learned
