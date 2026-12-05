// BTC Ledger Keeper: a preservation-first trend bot for the make.fun btc-ledger/v1 harness.
//
// It trades ETH, SOL and RAY against BTC on 15-minute candles quoted in BTC, starting from 1 BTC of paper
// money. The score is the final BTC times one minus the worst drawdown, so the bot's first job is to not give
// BTC back: it sits in BTC unless one asset shows a confirmed relative uptrend (it is beating BTC, not merely
// rising in dollars), then it holds that single strongest asset with a volatility-scaled trailing stop and
// leaves as soon as the trend breaks. Fewer, higher-conviction trades: every fill pays 0.3%, and the drawdown
// term punishes churn twice.
//
// The protocol (agent-fun/btc-ledger/v1), one JSON object per line each way, nothing else on either stream:
//   - In: one closed 15-minute candle per line, quoted in BTC:
//       {"asset":"ETH","t":<close, ms since the epoch>,"open":"...","high":"...","low":"...","close":"...","volume":"0"}
//     Prices are decimal integer strings in pBTC (10^-12 BTC) per whole unit; volume is always "0". Each step
//     sends one line per asset in the order ETH, SOL, RAY; an asset with no recorded candle gets no line.
//   - Out: exactly one decision per input line, for that line's asset, written before the next line is sent:
//       {"action":"hold"}  |  {"action":"buy","pct":N}  |  {"action":"sell","pct":N}   (N a whole number 20 to 100)
//     A decision fills at the asset's next candle open with a 0.3% fee; an order whose asset has no candle at
//     the next step is rejected, as is one decided on the last step.
//   - Read lines until end of input, then exit. Every line read is answered, an empty or unreadable one with
//     a hold, so the bot stays in lockstep whatever comes.
//
// How it decides (see STRATEGY.md for the full note):
//   - Per asset it keeps the BTC-quoted closes, a fast (8) and slow (32) EMA, 32-step and 96-step momentum,
//     and a 24-step mean absolute return as its volatility gauge.
//   - Entry gate (all must hold): 32-step momentum above 1.2%, 96-step momentum above 0.8%, fast EMA more
//     than 0.2% above slow EMA, close above the slow EMA, and close within 0.2% of the 96-step high (a
//     breakout, not a bounce inside a range). Among qualifying assets it takes the strongest (largest
//     32+96 momentum) and buys 80% of holdings, 95% when 32-step momentum exceeds 3%.
//   - One position at a time, bought only from flat, so a buy can never be rejected for want of BTC.
//   - Exits (sell 100%): a trailing stop 5x the volatility gauge below the peak close since entry, clamped
//     to 2.5%-7%; a hard stop 3.5% below the entry fill; 32-step momentum below -1%; fast EMA more than
//     0.3% below slow EMA; or 130 steps held with under 0.5% gained. At +7% it sells 25% once to bank part
//     of the move. After any exit it waits 8 steps before entering again.
//   - Near the end (step 284 of 288) it sells everything, so the last candles cannot mark the position down;
//     if it somehow never traded by step 255 it takes a 20% momentum trade so the entry clears the bar of
//     at least one filled trade.
//   - Fills are inferred exactly as the rules state: an order decided on an asset's line filled at that
//     asset's next candle open only when the next line closes exactly one step later; otherwise it was
//     rejected and nothing changed. Prices are read as float64 BTC amounts (pBTC / 1e12); every comparison
//     is a ratio, and the arithmetic is deterministic, so two runs answer identically.
//
// One file, no imports, erasable TypeScript: the grader runs `node /bot/main.ts` (node 22).

const STEP_MS = 15 * 60_000;
const N_STEPS = 288;
const FAST = 8;
const SLOW = 32;
const MOM_LB = 32;
const MOM_THR = 0.012;
const MOM2_LB = 96;
const MOM2_THR = 0.008;
const SPREAD_THR = 0.002;
const BRK_LB = 96;
const BRK_TOL = 0.002;
const TRAIL_K = 5.0;
const TRAIL_MIN = 0.025;
const TRAIL_MAX = 0.07;
const HARDSTOP = 0.035;
const EXIT_MOM = -0.01;
const EXIT_BAND = 0.003;
const TIMESTOP = 130;
const SCALE_AT = 0.07;
const COOL = 8;
const SIZE = 80;
const HOLD = { action: 'hold' } as const;

interface AssetState {
  hist: number[];
  ef: number | null;
  es: number | null;
}

const assets = new Map<string, AssetState>();
let firstT: number | null = null;
let held: string | null = null;
let pending: { side: 'buy' | 'sell'; asset: string; t: number; pct: number } | null = null;
let entryPx = 0;
let peak = 0;
let heldSteps = 0;
let scaled = false;
let weight = 0;
let coolUntil = -1;
let traded = false;

function ema(prev: number | null, x: number, span: number): number {
  return prev === null ? x : prev + (x - prev) * (2 / (span + 1));
}

function mom(a: AssetState, lb: number): number | null {
  const h = a.hist;
  return h.length > lb ? h[h.length - 1] / h[h.length - 1 - lb] - 1 : null;
}

function atr(a: AssetState): number {
  const h = a.hist;
  if (h.length < 3) return 0.002;
  const from = Math.max(1, h.length - 24);
  let sum = 0;
  for (let i = from; i < h.length; i++) sum += Math.abs(h[i] / h[i - 1] - 1);
  return sum / (h.length - from);
}

function trail(a: AssetState): number {
  return Math.max(TRAIL_MIN, Math.min(TRAIL_MAX, TRAIL_K * atr(a)));
}

interface Gate {
  m1: number;
  m2: number;
  ok: boolean;
}

function gate(a: AssetState): Gate | null {
  const h = a.hist;
  if (h.length < SLOW + 2 || a.ef === null || a.es === null) return null;
  const m1 = mom(a, MOM_LB);
  const m2 = mom(a, MOM2_LB);
  if (m1 === null || m2 === null) return null;
  const spread = a.ef / a.es - 1;
  let hi = 0;
  for (let i = Math.max(0, h.length - BRK_LB); i < h.length; i++) if (h[i] > hi) hi = h[i];
  const brk = h[h.length - 1] >= hi * (1 - BRK_TOL);
  const ok = m1 > MOM_THR && m2 > MOM2_THR && spread > SPREAD_THR && h[h.length - 1] > a.es && brk;
  return { m1, m2, ok };
}

function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const tt = t as number;
  if (firstT === null) firstT = tt;
  const step = Math.round((tt - firstT) / STEP_MS);
  const px = Number(close) / 1e12;
  let a = assets.get(asset);
  if (a === undefined) assets.set(asset, (a = { hist: [], ef: null, es: null }));

  // Settle this asset's pending order: it filled at this candle's open only when this is the very next step.
  if (pending !== null && pending.asset === asset) {
    if (tt === pending.t + STEP_MS) {
      if (pending.side === 'buy') {
        held = asset;
        entryPx = Number(open) / 1e12;
        peak = px;
        heldSteps = 0;
        scaled = false;
        weight = pending.pct / 100;
        traded = true;
      } else if (pending.pct >= 100) {
        held = null;
        weight = 0;
        coolUntil = step + COOL;
      } else {
        weight = Math.max(0, weight - pending.pct / 100);
      }
    }
    pending = null;
  }

  a.hist.push(px);
  a.ef = ema(a.ef, px, FAST);
  a.es = ema(a.es, px, SLOW);

  if (held === asset && step >= N_STEPS - 4) {
    pending = { side: 'sell', asset, t: tt, pct: 100 };
    return { action: 'sell', pct: 100 };
  }
  if (held === asset) {
    heldSteps++;
    if (px > peak) peak = px;
    const gain = px / entryPx - 1;
    const exit = (): object => {
      pending = { side: 'sell', asset, t: tt, pct: 100 };
      return { action: 'sell', pct: 100 };
    };
    if (px < peak * (1 - trail(a))) return exit();
    if (gain < -HARDSTOP) return exit();
    const m1 = mom(a, MOM_LB);
    if (m1 !== null && m1 < EXIT_MOM) return exit();
    if (a.ef !== null && a.es !== null && a.ef < a.es * (1 - EXIT_BAND)) return exit();
    if (heldSteps > TIMESTOP && gain < 0.005) return exit();
    if (gain > SCALE_AT && !scaled && weight > 0.35) {
      scaled = true;
      pending = { side: 'sell', asset, t: tt, pct: 25 };
      return { action: 'sell', pct: 25 };
    }
    return HOLD;
  }
  if (held !== null || pending !== null) return HOLD;
  if (step <= coolUntil) return HOLD;

  const g = gate(a);
  if (g === null || !g.ok) {
    if (!traded && step >= 255) {
      const m = mom(a, 24);
      if ((m !== null && m > 0) || step >= 270) {
        pending = { side: 'buy', asset, t: tt, pct: 20 };
        return { action: 'buy', pct: 20 };
      }
    }
    return HOLD;
  }
  // Take the strongest qualifying asset: stand aside when another asset's gate is clearly stronger.
  for (const [name, other] of assets) {
    if (name === asset) continue;
    const gx = gate(other);
    if (gx !== null && gx.ok && gx.m1 + gx.m2 > g.m1 + g.m2 + 0.004) return HOLD;
  }
  const size = g.m1 < 0.03 ? SIZE : Math.min(100, SIZE + 15);
  pending = { side: 'buy', asset, t: tt, pct: size };
  return { action: 'buy', pct: size };
}

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8: a "\r" stays inside its line (the replay
 * never sends one), an empty line is a line, and a last line with no newline is yielded too. Each is
 * answered before the next is read on.
 */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  // Wait for the pipe to take the answer before reading on: one line out per line in, in lockstep.
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
