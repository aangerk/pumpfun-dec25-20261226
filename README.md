# Pump.fun 6H Paper Sprint (Dec 25): Free Entry, Top 10 Paid

[![make.fun · u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899.svg)](https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899)
[![rank](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/aangerk/pumpfun-dec25-20261226/rank.svg)](https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899)
[![reward](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/aangerk/pumpfun-dec25-20261226/reward.svg)](https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899)

Entry for the make.fun bounty: https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899
Repository: `pumpfun-dec25-20261226`

## Strategy

Selective momentum on seasoned curves, flat size, mechanical exits,
guardrail pace probe. Fresh pump.fun curves are mostly bundled launches
that get dumped within seconds, so the bot never buys the create slot.
It waits until a curve is ~86s old and its 45-slot tape shows broad,
intense buy pressure near its local high — net inflow ≥ 1.2 SOL, ≥ 5
buys from ≥ 5 distinct buyers, sells ≤ 40% of buy SOL, no buyer over
70% of flow, price +5%…+60% vs the window start and ≥ 97% of the window
high, real reserve 1–50 SOL, creator not dumping — then buys one flat
0.18 SOL ticket (shrunk by the harness 1%-of-reserve cap; a cap-shrunk
first buy may be topped up to ticket size while price and flow hold).
No pyramiding past the ticket, one entry per mint, total exposure
≤ 1.0 SOL of the 10 SOL bankroll, at most 2 new entries per batch.

Exits: −4% stop, trailing stop armed at +4% with 10% giveback, half
sold at +27% with breakeven protection on the remainder, full
take-profit at +83%, creator-sell / heavy-outflow / staleness exits,
and a 600-slot (~2.1 min) hold cap. Guards: 8 consecutive stop-outs
pause new entries for 600 slots, and if cash plus liquidation value
falls below 9.2 SOL no new strategy positions open. Tiny 0.02 SOL
probe round trips on the most liquid touched curve keep the
≥ 20-coin guardrail on pace in a quiet final window.

Deterministic: no clock, no randomness, no network, no environment;
the two graded executions produce byte-identical action logs.
`vendor/makefun-bot.ts` is the kit SDK shim vendored byte-for-byte.

## Dev-window result (grade-local, this competition's kit)

- Net PnL **+0.3066 SOL** (return +3.07%, 90% interval −0.083…+0.797 SOL)
- 201 fills over 66 coins, 66 round trips, win rate 25.8%
- Max drawdown 1.14%; guardrails met (66 coins ≥ 0.01 SOL round trip)
- Fees 0.2234 SOL curve + 0.0213 SOL tx; at 2× fees net is +0.0766 SOL
- Top 3 coins made 42% of the gains; without them net is ~0.00 SOL —
  a real but concentrated edge, not a steady earner
- Determinism verified: two independent grade-local runs, identical
  `action_log_sha256`, L1 regrade reproduced byte for byte
