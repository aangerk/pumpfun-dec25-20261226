// SPDX-License-Identifier: MIT
// pumpfun-dec25-20261226
// Pump.fun 6H Paper Sprint (Dec 25): Free Entry, Top 10 Paid
// make.fun bounty u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899
//
// Deterministic paper-trading bot for pump.fun bonding curves
// (pumpfun-replay/v2, 10 SOL paper capital, ranked by net PnL on the
// unseen final window the house collects after the deadline; a prize
// needs net PnL > 0 after every fee, guardrails need >= 20 coins with
// a >= 0.01 SOL round trip and max drawdown <= 50%).
//
// Strategy: fresh pump.fun curves are mostly bundled launches that get
// dumped within seconds, and the fee stack (95 + 30 bps curve fees each
// way, ~0.000105 SOL tx fee per order, 2-slot latency, buys capped at
// 1% of real SOL reserve) punishes both dust orders and slow exits.
// So this bot never buys the create slot. It waits until a curve is
// seasoned (~90s old) and its recent tape shows broad, intense buy
// pressure near its local high -- several distinct buyers, sells a
// minority of flow, no single wallet dominating, creator not dumping --
// then buys one flat-size ticket (no pyramiding: adds buy the top of
// the same move and pay the fee stack again). Exits are mechanical and
// fast: tight stop, trailing stop, partial take-profit with breakeven
// protection on the remainder, full take-profit, creator-sell and
// heavy-outflow exits, staleness and a hard hold cap. Risk guards:
// at most 2 new entries per batch, total exposure capped well under
// the 10 SOL bankroll, one entry per mint, and a run of consecutive
// stop-outs pauses new entries so a hostile regime cannot bleed the
// account one ticket at a time. Tiny probe round trips on the most
// liquid touched curve keep the 20-coin guardrail on pace even if
// the final window is quiet.
//
// The protocol shim is the kit's sdk/ts/makefun-bot.ts vendored
// byte-for-byte in vendor/. Deterministic: no clock, no randomness,
// no network, no environment, no I/O beyond the harness protocol;
// iteration only over insertion-ordered maps/sets and a total-order
// sort for candidates, so the two graded executions produce
// byte-identical action logs.

import {
  runBot,
  type Batch,
  type BotState,
  type OrderInput,
  type Pubkey,
} from "./vendor/makefun-bot.ts";

// ------------------------------------------------------------------ tuning
// Slots are ~0.21s on the dev window. Values are re-validated on this
// competition's dev kit with grade-local (see STRATEGY.md for the run
// history); they are deliberately not the dev-window optimum, which
// would overfit one sampled day of launches.
const TAPE_WINDOW = 45; // slots of recent tape judged for entry (~10s)
const MIN_AGE = 400; // slots since create before entry (~86s)
const MAX_AGE = 60_000; // older curves are not fresh entries
const MIN_NET_SOL = 1.2; // net inflow over the tape window
const MIN_BUYS = 5;
const MIN_BUYERS = 5; // distinct buyers in the window
const MIN_PRICE_UP = 0.05; // price vs window start: moving, not flat
const MAX_PRICE_UP = 0.6; // ... but not already vertical
const NEAR_HIGH = 0.97; // price >= this share of the window high
const MAX_SELL_SHARE = 0.4; // sell SOL / buy SOL over the window
const MAX_BUYER_SHARE = 0.7; // largest single buyer share of buy SOL
const MIN_REAL_SOL = 1; // real reserve band: demand exists, move not done
const MAX_REAL_SOL = 50;
const TICKET_SOL = 0.18; // flat size; harness cap (1% of reserve) may shrink it
const MIN_BUY_SOL = 0.012; // below this the tx fee eats the trade
const MAX_EXPOSURE_SOL = 1.0; // total open cost cap vs 10 SOL bankroll
const BUY_SLIPPAGE_BPS = 800; // refuse fills >8% worse than decision price
const STOP_LOSS = 0.04; // -4% liquidation value vs cost
const TRAIL_ARM = 0.04; // arm trailing stop once up +4%
const TRAIL = 0.1; // exit on a 10% fall from the best ratio seen
const PARTIAL_AT = 0.27; // +27%: sell half once
const BREAKEVEN_AFTER_PARTIAL = 1.01; // then exit remainder at <=101% of cost
const TAKE_PROFIT = 0.83; // +83%: take it all
const MAX_HOLD_SLOTS = 600; // ~2.1 minutes, then leave regardless
const STALE_SLOTS = 700; // no trade for this long = dead tape
const CREATOR_SELL_EXIT_SOL = 0.15; // creator dumped this much = leave
const OUTFLOW_EXIT_SOL = 1.5; // net outflow over window while not up
const COOLDOWN_SLOTS = 800; // after a position closes, ignore the mint
const MAX_NEW_PER_BATCH = 2;
const STOP_STREAK_LIMIT = 8; // consecutive stop-outs before a pause
const PAUSE_SLOTS = 600; // entry pause after a stop streak (~2 min)
const EQUITY_FLOOR_SOL = 9.2; // cash + liquidation below this: no new entries
const PACE_TARGET_TRIPS = 24; // guardrail is 20; pace to 24 for margin
const PACE_HORIZON_SLOTS = 85_000; // reach the pace early, probes are cheap
const PROBE_SOL = 0.02; // guardrail probe size (>= 0.01 floor, with margin)
const FEE_KEEP = 1 - 0.0125; // 95 protocol + 30 creator bps, approximately
const SOL = 1e9;

interface TapeTrade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number; // virtual quote / virtual token, post-trade
}

interface MintInfo {
  createdSlot: number | null;
  creator: string | null;
  creatorSoldSol: number;
  trades: TapeTrade[];
  lastTradeSlot: number;
  entries: number;
  cooldownUntil: number;
}

interface HeldInfo {
  firstSlot: number;
  peakRatio: number; // best liquidation value / cost seen
  partialDone: boolean;
  probe: boolean;
  sellSent: boolean;
  countedStop: boolean; // stop-streak bookkeeping done for this exit
  spentSol: number; // buys decided for this position (approx, incl. pending)
  lastBuySlot: number;
  lastBuyPrice: number;
}

const infos = new Map<Pubkey, MintInfo>();
const held = new Map<Pubkey, HeldInfo>();
const boughtMints = new Set<Pubkey>(); // filled buys >= 0.01 SOL
const tripMints = new Set<Pubkey>(); // bought and later sold (filled)
let firstSlot: number | null = null;
let stopStreak = 0;
let pauseUntilSlot = -1;

function info(mint: Pubkey): MintInfo {
  let m = infos.get(mint);
  if (!m) {
    m = {
      createdSlot: null,
      creator: null,
      creatorSoldSol: 0,
      trades: [],
      lastTradeSlot: -1,
      entries: 0,
      cooldownUntil: 0,
    };
    infos.set(mint, m);
  }
  return m;
}

function priceOf(state: BotState, mint: Pubkey): number {
  const c = state.curves.get(mint);
  if (!c || c.virtual_token_reserves === 0n) return 0;
  return Number(c.virtual_quote_reserves) / Number(c.virtual_token_reserves);
}

function realSol(state: BotState, mint: Pubkey): number {
  const c = state.curves.get(mint);
  return c ? Number(c.real_quote_reserves) / SOL : 0;
}

/** Approx net SOL from selling `tokens` into the curve now, fees off. */
function liquidationSol(state: BotState, mint: Pubkey, tokens: bigint): number {
  const c = state.curves.get(mint);
  if (!c || tokens <= 0n) return 0;
  const vq = Number(c.virtual_quote_reserves) / SOL;
  const vt = Number(c.virtual_token_reserves);
  const t = Number(tokens);
  if (vq <= 0 || vt <= 0) return 0;
  return ((vq * t) / (vt + t)) * FEE_KEEP;
}

interface WindowStats {
  net: number;
  buySol: number;
  sellSol: number;
  buys: number;
  buyers: number;
  maxBuyerShare: number;
  startPrice: number;
  highPrice: number;
}

function windowStats(m: MintInfo, slot: number): WindowStats {
  const from = slot - TAPE_WINDOW;
  let net = 0;
  let buySol = 0;
  let sellSol = 0;
  let buys = 0;
  let high = 0;
  let startPrice = 0;
  const perBuyer = new Map<string, number>();
  for (let i = m.trades.length - 1; i >= 0; i--) {
    const t = m.trades[i]!;
    if (t.slot <= from) {
      startPrice = t.price;
      break;
    }
    if (t.price > high) high = t.price;
    if (t.buy) {
      buys++;
      buySol += t.sol;
      net += t.sol;
      perBuyer.set(t.user, (perBuyer.get(t.user) ?? 0) + t.sol);
    } else {
      sellSol += t.sol;
      net -= t.sol;
    }
  }
  let maxShare = 0;
  if (buySol > 0) {
    for (const v of perBuyer.values()) maxShare = Math.max(maxShare, v / buySol);
  }
  return {
    net,
    buySol,
    sellSol,
    buys,
    buyers: perBuyer.size,
    maxBuyerShare: maxShare,
    startPrice,
    highPrice: high,
  };
}

function ingest(batch: Batch): Set<Pubkey> {
  const touched = new Set<Pubkey>();
  for (const f of batch.fills) {
    if (f.status !== "filled") continue;
    const q = Number(f.quote_lamports) / SOL;
    if (f.side === "buy" && q >= 0.01) boughtMints.add(f.mint);
    if (f.side === "sell" && boughtMints.has(f.mint)) tripMints.add(f.mint);
  }
  for (const e of batch.events) {
    const m = info(e.mint);
    touched.add(e.mint);
    if (e.event === "CreateEvent") {
      m.createdSlot = e.slot;
      m.creator = e.creator;
    } else if (e.event === "TradeEvent") {
      const vt = Number(e.virtual_token_reserves);
      const price = vt > 0 ? Number(e.virtual_quote_reserves) / vt : 0;
      const sol = Number(e.quote_amount ?? e.sol_amount) / SOL;
      m.trades.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price });
      if (m.trades.length > 4000) m.trades.splice(0, m.trades.length - 4000);
      m.lastTradeSlot = e.slot;
      if (!e.is_buy && m.creator !== null && e.user === m.creator) {
        m.creatorSoldSol += sol;
      }
      if (m.creator === null && e.creator) m.creator = e.creator;
    }
  }
  return touched;
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const slot = batch.slot;
    if (firstSlot === null) firstSlot = slot;
    const touched = ingest(batch);
    const orders: OrderInput[] = [];
    const caps = state.hello.caps;
    const txSol = Number(state.txFeeLamports()) / SOL;
    let freeSol = Number(state.freeCashLamports()) / SOL;

    const pendingBuy = new Set<Pubkey>();
    const pendingSell = new Set<Pubkey>();
    for (const p of state.pending.values()) {
      if (p.order.side === "buy") pendingBuy.add(p.order.mint);
      else pendingSell.add(p.order.mint);
    }

    // Drop held records for positions that are gone with nothing pending.
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint) && !pendingBuy.has(mint) && !pendingSell.has(mint)) {
        held.delete(mint);
        const m = infos.get(mint);
        if (m) m.cooldownUntil = Math.max(m.cooldownUntil, slot + COOLDOWN_SLOTS);
      }
    }

    // ---- exits first: they free position slots and cap drawdown ----
    let exposureSol = 0;
    for (const pos of state.positions.values()) {
      exposureSol += Number(pos.cost_lamports) / SOL;
    }

    for (const [mint, pos] of state.positions) {
      const h = held.get(mint);
      const cost = Number(pos.cost_lamports) / SOL;
      const value = liquidationSol(state, mint, pos.token_amount);
      const ratio = cost > 0 ? value / cost : 1;
      if (h) h.peakRatio = Math.max(h.peakRatio, ratio);
      if (pendingSell.has(mint) || orders.length >= caps.max_orders_per_batch) continue;
      const m = infos.get(mint);
      const curve = state.curves.get(mint);
      let exit = false;
      let partial = false;
      let hitStop = false;
      let hitWin = false;
      if (h?.probe) exit = true; // guardrail probe: sell as soon as it lands
      else if (h?.partialDone && ratio <= BREAKEVEN_AFTER_PARTIAL) exit = true;
      else if (ratio <= 1 - STOP_LOSS) { exit = true; hitStop = true; }
      else if (ratio >= 1 + TAKE_PROFIT) { exit = true; hitWin = true; }
      else if (h && h.peakRatio >= 1 + TRAIL_ARM && ratio <= h.peakRatio * (1 - TRAIL)) {
        exit = true;
        hitWin = h.peakRatio > 1.05;
      } else if (m && m.creatorSoldSol >= CREATOR_SELL_EXIT_SOL && ratio < 1.25) exit = true;
      else if (h && slot - h.firstSlot >= MAX_HOLD_SLOTS) exit = true;
      else if (m && m.lastTradeSlot >= 0 && slot - m.lastTradeSlot >= STALE_SLOTS && ratio < 1.1) exit = true;
      else if (m && ratio < 1.05 && windowStats(m, slot).net <= -OUTFLOW_EXIT_SOL) exit = true;
      else if (h && !h.partialDone && ratio >= 1 + PARTIAL_AT) partial = true;
      if (curve?.complete) exit = false; // harness closes completed curves itself
      if (exit) {
        orders.push({ side: "sell", mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (h) {
          h.sellSent = true;
          // Stop-streak guard: count each strategy exit once, at decision.
          if (!h.probe && !h.countedStop) {
            h.countedStop = true;
            if (hitStop) {
              stopStreak += 1;
              if (stopStreak >= STOP_STREAK_LIMIT) {
                pauseUntilSlot = slot + PAUSE_SLOTS;
                stopStreak = 0;
              }
            } else if (hitWin) {
              stopStreak = 0;
            }
          }
        }
        freeSol -= txSol;
      } else if (partial && h) {
        h.partialDone = true;
        orders.push({
          side: "sell",
          mint,
          token_amount: pos.token_amount / 2n,
          max_slippage_bps: 10_000,
        });
        freeSol -= txSol;
      }
    }

    // ---- top-up: a cap-shrunk first buy may be topped up to ticket size
    // once, only while price holds and tape flow stays positive. This is
    // not pyramiding past the ticket: total spent never exceeds it.
    if (slot >= pauseUntilSlot) {
      for (const [mint] of state.positions) {
        if (orders.length >= caps.max_orders_per_batch) break;
        const h = held.get(mint);
        if (!h || h.probe || h.sellSent || pendingSell.has(mint) || pendingBuy.has(mint)) continue;
        if (slot - h.lastBuySlot < 12) continue;
        if (h.spentSol >= TICKET_SOL || exposureSol >= MAX_EXPOSURE_SOL) continue;
        const price = priceOf(state, mint);
        if (price <= 0 || price < h.lastBuyPrice * 0.99) continue;
        const m = infos.get(mint);
        if (!m || windowStats(m, slot).net <= 0) continue;
        const capSol = Number(state.maxBuyLamports(mint)) / SOL;
        const amount = Math.min(0.04, capSol, TICKET_SOL - h.spentSol, MAX_EXPOSURE_SOL - exposureSol);
        if (amount < MIN_BUY_SOL || freeSol < amount + txSol) continue;
        orders.push({
          side: "buy",
          mint,
          quote_lamports: BigInt(Math.floor(amount * SOL)),
          max_slippage_bps: BUY_SLIPPAGE_BPS,
        });
        h.spentSol += amount;
        h.lastBuySlot = slot;
        h.lastBuyPrice = price;
        exposureSol += amount;
        freeSol -= amount + txSol;
      }
    }

    // ---- fresh entries among curves that traded in this batch ----
    let slotsFree = caps.max_open_positions - state.committedPositionCount();
    // Equity guard (DeepSeek review): if cash plus the liquidation value
    // of open positions has fallen 0.8 SOL under the 10 SOL bankroll,
    // stop opening strategy positions; probes still run for the
    // guardrail. On the dev window (max drawdown ~1.1%) this never binds.
    let equitySol = Number(state.cash) / SOL;
    for (const [mint, pos] of state.positions) {
      equitySol += liquidationSol(state, mint, pos.token_amount);
    }
    const candidates: { mint: Pubkey; score: number }[] = [];
    if (
      slotsFree > 0 &&
      exposureSol < MAX_EXPOSURE_SOL &&
      slot >= pauseUntilSlot &&
      equitySol >= EQUITY_FLOOR_SOL
    ) {
      for (const mint of touched) {
        if (state.positions.has(mint) || pendingBuy.has(mint) || held.has(mint)) continue;
        const m = infos.get(mint);
        const curve = state.curves.get(mint);
        if (!m || !curve || curve.complete || m.createdSlot === null) continue;
        const age = slot - m.createdSlot;
        if (age < MIN_AGE || age > MAX_AGE) continue;
        if (m.entries >= 1 || slot < m.cooldownUntil) continue; // one entry per mint
        if (m.creatorSoldSol >= CREATOR_SELL_EXIT_SOL) continue;
        const rq = realSol(state, mint);
        if (rq < MIN_REAL_SOL || rq > MAX_REAL_SOL) continue;
        const capSol = Number(state.maxBuyLamports(mint)) / SOL;
        if (capSol < MIN_BUY_SOL) continue;
        const w = windowStats(m, slot);
        if (w.net < MIN_NET_SOL || w.buys < MIN_BUYS || w.buyers < MIN_BUYERS) continue;
        if (w.buySol <= 0 || w.sellSol > MAX_SELL_SHARE * w.buySol) continue;
        if (w.maxBuyerShare > MAX_BUYER_SHARE) continue;
        const price = priceOf(state, mint);
        if (price <= 0 || w.highPrice <= 0 || price < NEAR_HIGH * w.highPrice) continue;
        if (w.startPrice > 0) {
          const up = price / w.startPrice - 1;
          if (up < MIN_PRICE_UP || up > MAX_PRICE_UP) continue;
        }
        const score = w.net + 0.15 * w.buyers + Math.min(rq, 20) * 0.02;
        candidates.push({ mint, score });
      }
      candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
    }

    let newCount = 0;
    for (const c of candidates) {
      if (newCount >= MAX_NEW_PER_BATCH || slotsFree <= 0) break;
      if (orders.length >= caps.max_orders_per_batch) break;
      const capSol = Number(state.maxBuyLamports(c.mint)) / SOL;
      const amount = Math.min(TICKET_SOL, capSol, MAX_EXPOSURE_SOL - exposureSol);
      if (amount < MIN_BUY_SOL || freeSol < amount + txSol) continue;
      orders.push({
        side: "buy",
        mint: c.mint,
        quote_lamports: BigInt(Math.floor(amount * SOL)),
        max_slippage_bps: BUY_SLIPPAGE_BPS,
      });
      const m = info(c.mint);
      m.entries++;
      held.set(c.mint, {
        firstSlot: slot,
        peakRatio: 1,
        partialDone: false,
        probe: false,
        sellSent: false,
        countedStop: false,
        spentSol: amount,
        lastBuySlot: slot,
        lastBuyPrice: priceOf(state, c.mint),
      });
      exposureSol += amount;
      freeSol -= amount + txSol;
      slotsFree--;
      newCount++;
    }

    // ---- guardrail pace probe ----
    // If completed round trips lag the pace needed for >= 20 coins, buy a
    // tiny probe on the most liquid touched curve we do not hold; the exit
    // block above sells it on the first batch after it lands. Probes run
    // even during a stop-streak pause: the guardrail is not optional.
    const elapsed = slot - (firstSlot ?? slot);
    const paceNeeded = Math.min(
      PACE_TARGET_TRIPS,
      Math.floor((elapsed / PACE_HORIZON_SLOTS) * PACE_TARGET_TRIPS),
    );
    const tripsDone =
      tripMints.size + [...held.values()].filter((h) => h.probe).length;
    if (
      tripsDone < paceNeeded &&
      slotsFree > 0 &&
      newCount === 0 &&
      orders.length < caps.max_orders_per_batch
    ) {
      let best: Pubkey | null = null;
      let bestRq = 0;
      for (const mint of touched) {
        if (state.positions.has(mint) || pendingBuy.has(mint) || held.has(mint)) continue;
        if (tripMints.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (!curve || curve.complete) continue;
        const rq = realSol(state, mint);
        const capSol = Number(state.maxBuyLamports(mint)) / SOL;
        if (rq < 3 || capSol < PROBE_SOL) continue;
        if (rq > bestRq) {
          bestRq = rq;
          best = mint;
        }
      }
      if (best !== null && freeSol >= PROBE_SOL + txSol) {
        orders.push({
          side: "buy",
          mint: best,
          quote_lamports: BigInt(Math.floor(PROBE_SOL * SOL)),
          max_slippage_bps: 3000,
        });
        held.set(best, {
          firstSlot: slot,
          peakRatio: 1,
          partialDone: true,
          probe: true,
          sellSent: false,
          countedStop: true,
          spentSol: PROBE_SOL,
          lastBuySlot: slot,
          lastBuyPrice: priceOf(state, best),
        });
      }
    }

    return orders.slice(0, caps.max_orders_per_batch);
  },
});
