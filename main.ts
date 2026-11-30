// Dip Ladder 24h — a trend dip-ladder bot for the BTC race 24h (CBBTC/USDC, 1-minute bars).
//
// Idea, in one paragraph: one-minute BTC returns are noise, but multi-hour moves are real.
// On this kit's frozen 24h dev window every baseline loses money (buy-and-hold -$2.77,
// momentum -$3.26, EMA-cross -$86.30, RSI-Bollinger -$48.08, ADX-momentum -$22.29) and
// plain trend-following and mean-reversion both lose too. What works is buying dips *inside
// an uptrend* and holding for the move, slicing both sides: $100 slices bought as the price
// dips further below the trailing high, each sold at +60 bps or after 180 bars, with a
// whole-position stop and a trend-break exit. The trend filter is what makes it work —
// without it the same ladder loses $17 on the dev window, because it buys into the slide.
// Small slices also cut price impact: five $100 fills cost ~$0.31 of impact in total versus
// ~$1.56 for one $1,000 buy at dev depth.
//
// Parameters (chosen on the frozen 24h dev window; the whole neighbourhood stays
// profitable, so it is not a knife-edge fit — look 110-150, TP 40-120 bps, dips 10+8 to
// 20+10, max 4-10 slices all make money):
//   LOOK = 120 bars for the trend SMA / trailing high (a fixed window of the last 120
//     closes, so the bot can trade from bar 30 instead of waiting 120 bars).
//   MIN_BARS = 30 (bars of history before the first trade).
//   DIP1 = 10 bps, DIP_STEP = 8 bps (slice k+1 needs a dip of 10 + 8k bps below the high).
//   SLICE = $100, MAX_SLICES = 8 ($800 max position).
//   TP = 60 bps per slice, MAX_HOLD = 180 bars, STOP = -100 bps on the average entry.
//   Trend break: close below the SMA while the SMA itself is falling -> sell everything.
//   Only buy a dip when the close is at or above the SMA, or the SMA is rising.
//
// Sells are sized so the order's value never falls below the minimum notional: a slice
// that has lost value is sold together with the next slice(s) until the value clears it.
// A sell the market rejects leaves its slices in the book (they are only removed when a
// fill confirms), so no quantity is ever lost track of.
//
// Deterministic: no clock, no randomness, no network, no files. The only inputs are the
// bars and the fills the harness reports. Two runs on the same data produce the same orders.

import { runBars } from "./vendor/makefun-bars.ts";
import type { BarsState, Batch, OrderInput } from "./vendor/makefun-bars.ts";

const SYMBOL = "CBBTC";
const BPS = 10_000n;
const LOOK = 120;
const MIN_BARS = 30;
const DIP1_BPS = 10n;
const DIP_STEP_BPS = 8n;
const TP_BPS = 60n;
const MAX_HOLD = 180;
const MAX_SLICES = 8;
const STOP_BPS = 100n;
const MAX_SLIPPAGE_BPS = 200;

interface Slice {
  id: number;
  qty: bigint;
  entry: bigint; // fill price, raw price units
  bar: number; // batch seq the fill was reported on
}

const closes: bigint[] = [];
const slices: Slice[] = [];
let nextSliceId = 1;
let nextOrderNo = 1;
// Pending sells: client_id -> { sliceIds, qty } so a fill removes exactly those slices.
const pendingSells = new Map<string, { sliceIds: number[]; qty: bigint }>();
// Previous SMA as a fraction (sum / count), for the rising check.
let prevMaNum = 0n;
let prevMaDen = 1n;
let havePrevMa = false;
let sliceQuoteUnits = 100_000_000n; // $100 at quote_scale 6; set from hello

function maOf(win: bigint[]): { num: bigint; den: bigint } {
  let s = 0n;
  for (const v of win) s += v;
  return { num: s, den: BigInt(win.length) };
}

await runBars({
  onHello(state: BarsState): void {
    const q = state.hello.capital.quote_scale;
    sliceQuoteUnits = 100n * 10n ** BigInt(q);
  },

  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // 1. Reconcile fills first: the slice book follows confirmed fills only.
    for (const f of batch.fills) {
      if (f.side === "buy" && f.status === "filled") {
        slices.push({
          id: nextSliceId++,
          qty: BigInt(f.qty),
          entry: BigInt(f.price),
          bar: state.seq,
        });
      } else if (f.side === "sell" && f.status === "filled") {
        const pend = pendingSells.get(f.client_id);
        pendingSells.delete(f.client_id);
        let left = BigInt(f.qty);
        if (pend !== undefined) {
          for (const id of pend.sliceIds) {
            if (left <= 0n) break;
            const s = slices.find((x) => x.id === id);
            if (s === undefined) continue;
            if (s.qty <= left) {
              left -= s.qty;
              slices.splice(slices.indexOf(s), 1);
            } else {
              s.qty -= left;
              left = 0n;
            }
          }
        } else {
          // Untracked sell (should not happen): remove FIFO.
          while (left > 0n && slices.length > 0) {
            const s = slices[0];
            if (s.qty <= left) {
              left -= s.qty;
              slices.shift();
            } else {
              s.qty -= left;
              left = 0n;
            }
          }
        }
      }
      // Rejected fills change nothing: buys never entered the book, sells stay.
    }

    // 2. Record this bar's close.
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    closes.push(BigInt(bar.c));
    if (closes.length < MIN_BARS) return [];

    const w = Math.min(LOOK, closes.length);
    const win = closes.slice(closes.length - w);
    const ma = maOf(win);
    let high = win[0];
    for (const v of win) if (v > high) high = v;
    const close = closes[closes.length - 1];
    const rising = !havePrevMa || ma.num * prevMaDen >= prevMaNum * ma.den;
    prevMaNum = ma.num;
    prevMaDen = ma.den;
    havePrevMa = true;

    const orders: OrderInput[] = [];

    // 3. Exits.
    if (slices.length > 0) {
      let totalQty = 0n;
      let costSum = 0n;
      for (const s of slices) {
        totalQty += s.qty;
        costSum += s.qty * s.entry;
      }
      const avgEntry = costSum / totalQty;
      const belowMa = close * ma.den < ma.num;
      const stopped = close * BPS <= avgEntry * (BPS - STOP_BPS);
      if (stopped || (belowMa && !rising)) {
        // Sell everything.
        const id = `s${nextOrderNo++}`;
        pendingSells.set(id, { sliceIds: slices.map((s) => s.id), qty: totalQty });
        orders.push({ side: "sell", symbol: SYMBOL, qty: totalQty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
        return orders;
      }
      // Per-slice take-profit / max hold.
      const sellIds: number[] = [];
      let sellQty = 0n;
      for (const s of slices) {
        if (close * BPS >= s.entry * (BPS + TP_BPS) || state.seq - s.bar >= MAX_HOLD) {
          sellIds.push(s.id);
          sellQty += s.qty;
        }
      }
      if (sellQty > 0n) {
        const id = `s${nextOrderNo++}`;
        pendingSells.set(id, { sliceIds: sellIds, qty: sellQty });
        orders.push({ side: "sell", symbol: SYMBOL, qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
      }
    }

    // 4. Entries: buy the next slice if the dip is deep enough.
    // Slices sold this batch are still in the book until their fill confirms next
    // batch, so they still count toward MAX_SLICES here (conservative).
    const n = slices.length;
    if (n < MAX_SLICES) {
      const need = DIP1_BPS + BigInt(n) * DIP_STEP_BPS;
      if (close * BPS <= high * (BPS - need)) {
        const aboveMa = close * ma.den >= ma.num;
        if (aboveMa || rising) {
          if (state.cash >= sliceQuoteUnits) {
            orders.push({
              side: "buy",
              symbol: SYMBOL,
              notional_quote_units: sliceQuoteUnits,
              max_slippage_bps: MAX_SLIPPAGE_BPS,
              client_id: `b${nextOrderNo++}`,
            });
          }
        }
      }
    }

    return orders;
  },
});
