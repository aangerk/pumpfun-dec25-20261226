# Strategy — Pump.fun 6H Paper Sprint (Dec 25)

Bounty: https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899
(`strategy_note_required: false` in the kit; this note is voluntary.)

## Rules that shape the design

`pumpfun-replay/v2`: 10 SOL paper capital, ranked by net PnL on the
unseen final window collected after the deadline (kit criteria: 24h of
SOL-quoted non-mayhem bonding-curve events), prize only if net > 0 after
every fee. Guardrails: ≥ 20 coins with a ≥ 0.01 SOL round trip, max
drawdown ≤ 50%. Caps: 5 open positions, each buy ≤ 1% of real SOL
reserve, 16 orders/batch, 2-slot latency, curve fees 95 + 30 bps each
way, ~0.000105 SOL tx fee per order, 2% failed-tx fee, no shorts, no
leverage. The fee stack punishes dust orders and slow exits; most fresh
curves die within slots.

## Entry

Never the create slot. A curve must be 400–60,000 slots old (~86s+) and
its last-45-slot tape must show broad, intense buy pressure near its
local high: net inflow ≥ 1.2 SOL, ≥ 5 buys, ≥ 5 distinct buyers, sell
SOL ≤ 40% of buy SOL, largest buyer ≤ 70% of buy SOL, price +5%…+60%
vs window start and ≥ 97% of the window high, real reserve 1–50 SOL,
creator sold < 0.15 SOL. Flat 0.18 SOL ticket (harness cap may shrink
it); a cap-shrunk first buy may be topped up once per 12 slots, ≤ 0.04
SOL at a time, only while price ≥ 99% of last buy and tape flow is
positive, never past ticket size. One entry per mint, ≤ 2 new entries
per batch, total exposure ≤ 1.0 SOL, buy slippage cap 800 bps.

## Exit

Mechanical and fast, valued at fee-net liquidation value vs cost:
−4% stop; trailing stop armed at +4%, exit on 10% giveback from peak;
sell half at +27%, then exit the remainder at ≤ 101% of remaining cost;
full take-profit at +83%; creator sold ≥ 0.15 SOL (while < +25%);
45-slot net outflow ≥ 1.5 SOL while not up; 700 slots without a trade;
600-slot (~2.1 min) hold cap.

## Guards

8 consecutive stop-outs pause new entries 600 slots; cash + liquidation
value below 9.2 SOL stops new strategy entries (probes exempt). Probe:
if completed round trips lag a 24-trip / 85,000-slot pace, buy 0.02 SOL
of the most liquid touched curve (real reserve ≥ 3 SOL) and sell it on
the first batch after it lands — the 20-coin guardrail is met even in a
quiet window.

## Tuning history (this kit's dev window, grade-local)

- V1 flat 0.15 SOL ticket, 5-stop/1200-slot pause, no top-up:
  +0.1439 SOL, 143 fills, 66 coins.
- Ticket 0.18 SOL: +0.1876 SOL.
- Pause relaxed to 8 stops / 600 slots: +0.1884 SOL (the tighter pause
  was skipping re-entries, not saving money).
- Cap-shrink top-up added: +0.2584 SOL, 200 fills, win rate 24.2%.
- DeepSeek review adopted: near-high 94% → 97% (+0.3066 SOL, top-3
  share 44% → 42%, without-top-3 ≈ 0.00) and an equity-floor entry
  guard (9.2 SOL; never binds on dev, pure tail insurance).
- DeepSeek review tested and rejected: trail arm +4%→+6% / giveback
  10%→8% (+0.2671 SOL, worse — reverted). Not adopted: cutting the
  ticket to 0.12–0.15 or disabling the top-up (both were the two
  largest measured dev improvements; shrinking them trades measured
  edge for unmeasured comfort), raising min real reserve to 3 SOL
  (the harness 1% cap already bounds order-vs-reserve impact), and
  redefining the guardrail (it is the harness's, not ours to change).

## Final dev result

Net **+0.306566130 SOL**, 201 fills, 66 coins / 66 round trips, win
rate 25.8%, max drawdown 1.14%, fees 0.2234 + 0.0213 SOL, 2×-fee net
+0.0766 SOL, guardrails met. Two independent grade-local runs gave the
identical `action_log_sha256`
`783aae0ee571eec9186861bab352fc0a0b128572fca2dd38c62ada07cfbbc1b6`
(L1 regrade reproduced byte for byte). Honest caveat: top 3 coins are
42% of gains and the 90% interval (−0.083…+0.797) crosses zero — this
is a concentrated momentum edge, not a steady earner.
