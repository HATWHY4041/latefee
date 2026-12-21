// Encoding and maths shared by the scripts, the keeper and the web app.
// Nothing here touches the network.
import { Address, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";

/** Token units per dollar (Stellar assets use 7 decimals). */
export const UNIT = 10_000_000n;

export const toUnits = (dollars) => BigInt(Math.round(Number(dollars) * 1e7));
export const fromUnits = (units) => Number(BigInt(units)) / 1e7;
export const fmtUsd = (units) =>
  "$" + fromUnits(units).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ---------- ScVal builders ----------

export const sym = (s) => nativeToScVal(s, { type: "symbol" });
export const u32 = (n) => nativeToScVal(Number(n), { type: "u32" });
export const u64 = (n) => nativeToScVal(BigInt(n), { type: "u64" });
export const i128 = (n) => nativeToScVal(BigInt(n), { type: "i128" });
export const addr = (a) => Address.fromString(a).toScVal();
export const addrVec = (list) => xdr.ScVal.scvVec(list.map(addr));

/** A contracttype struct: a map with symbol keys in sorted order. */
export function struct(fields) {
  const keys = Object.keys(fields).sort();
  return xdr.ScVal.scvMap(
    keys.map((k) => new xdr.ScMapEntry({ key: sym(k), val: fields[k] }))
  );
}

/** A contracttype enum variant: vec[symbol, ...values]. */
export const variant = (name, ...vals) => xdr.ScVal.scvVec([sym(name), ...vals]);

export function configVal(c) {
  return struct({
    admin: addr(c.admin),
    token: addr(c.token),
    attestors: addrVec(c.attestors),
    quorum: u32(c.quorum),
    tolerance_secs: u64(c.toleranceSecs),
    oracle_timeout_secs: u64(c.oracleTimeoutSecs),
  });
}

export function termsVal(t) {
  return struct({
    scheduled_arrival: u64(t.scheduledArrival),
    sales_close: u64(t.salesClose),
    premium: i128(t.premium),
    rate_per_min: i128(t.ratePerMin),
    grace_mins: u32(t.graceMins),
    cap: i128(t.cap),
  });
}

export const arrivedVal = (unixSecs) => variant("Arrived", u64(unixSecs));
export const cancelledVal = () => variant("Cancelled");

// ---------- decoding ----------

export const native = (scv) => scValToNative(scv);

/** ["Landed", 123n] | ["Open"] -> { kind, at? } */
export function decodeStatus(s) {
  const [kind, at] = Array.isArray(s) ? s : [s];
  return at === undefined ? { kind } : { kind, at: Number(at) };
}

export function decodeTerms(t) {
  return {
    scheduledArrival: Number(t.scheduled_arrival),
    salesClose: Number(t.sales_close),
    premium: BigInt(t.premium),
    ratePerMin: BigInt(t.rate_per_min),
    graceMins: Number(t.grace_mins),
    cap: BigInt(t.cap),
  };
}

export function decodeFlight(f) {
  return {
    id: String(f.id),
    terms: decodeTerms(f.terms),
    status: decodeStatus(f.status),
    policies: Number(f.policies),
    settled: Number(f.settled),
  };
}

export function decodePolicy(p) {
  const [state, amount] = Array.isArray(p.state) ? p.state : [p.state];
  return {
    id: Number(p.id),
    flight: String(p.flight),
    holder: p.holder,
    terms: decodeTerms(p.terms),
    state,
    amount: amount === undefined ? null : BigInt(amount),
  };
}

export function decodeReport(r) {
  const [kind, at] = Array.isArray(r) ? r : [r];
  return at === undefined ? { kind } : { kind, at: Number(at) };
}

// ---------- maths (mirrors contracts/latefee/src/math.rs) ----------

export function minutesLate(scheduled, actual) {
  return actual > scheduled ? Math.floor((actual - scheduled) / 60) : 0;
}

export function payoutFor(terms, late) {
  const grace = BigInt(terms.graceMins);
  const l = BigInt(late);
  if (l <= grace) return 0n;
  const raw = (l - grace) * BigInt(terms.ratePerMin);
  return raw > BigInt(terms.cap) ? BigInt(terms.cap) : raw;
}

/** Mirrors pick_consensus: returns { kind: "Cancelled" } | { kind: "Landed", at } | null */
export function pickConsensus(reports, quorum, tolerance) {
  let cancelled = 0;
  const times = [];
  for (const r of reports) {
    if (r.kind === "Cancelled") cancelled++;
    else times.push(r.at);
  }
  if (cancelled >= quorum) return { kind: "Cancelled" };
  times.sort((a, b) => a - b);
  const n = times.length;
  if (n < quorum) return null;
  let bestStart = 0;
  let bestLen = 0;
  let j = 0;
  for (let i = 0; i < n; i++) {
    if (j < i) j = i;
    while (j + 1 < n && times[j + 1] - times[i] <= tolerance) j++;
    const len = j - i + 1;
    if (len > bestLen) {
      bestLen = len;
      bestStart = i;
    }
  }
  if (bestLen < quorum) return null;
  const mid = bestStart + Math.floor(bestLen / 2);
  const median =
    bestLen % 2 === 1 ? times[mid] : times[mid - 1] + Math.floor((times[mid] - times[mid - 1]) / 2);
  return { kind: "Landed", at: median };
}
