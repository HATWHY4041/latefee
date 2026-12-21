// One keeper pass: attest, void and settle. Used by the keeper script, the demo
// and CI. Every action is a normal public contract call; the keeper holds no
// special power except its attestor keys.
import { minutesLate, fromUnits } from "./codec.mjs";

/**
 * @param {object} o
 * @param {import("./latefee.mjs").LateFeeClient} o.lf
 * @param {{signer:any, source:any}[]} o.attestors  signer + data source per attestor
 * @param {any} o.payer      signer that pays fees for void/settle calls
 * @param {(id:string)=>object} o.metaFor  flight metadata for the sources
 * @param {(msg:string)=>void} [o.log]
 */
export async function keeperPass({ lf, attestors, payer, metaFor, log = console.log, now }) {
  const t = now ?? Math.floor(Date.now() / 1000);
  const cfg = await lf.config();
  const flights = await lf.flights();
  const actions = [];

  for (const f of flights) {
    if (f.status.kind !== "Open" || t < f.terms.salesClose) continue;
    const reports = await lf.reports(f.id);
    let status = f.status;
    for (const a of attestors) {
      if (status.kind !== "Open") break;
      if (reports[a.signer.publicKey]) continue;
      let report = null;
      try {
        report = await a.source.report(metaFor(f.id), f, t);
      } catch (e) {
        log(`  ${a.source.name}: source error on ${f.id}: ${e.message}`);
      }
      if (!report) continue;
      // Stay a little behind the ledger clock so "arrival in the future" can't trip.
      if (report.kind === "Arrived" && report.at > t - 5) continue;
      try {
        const r = await lf.attest(a.signer, f.id, report);
        status = r.status;
        const what =
          report.kind === "Cancelled"
            ? "cancelled"
            : `landed ${minutesLate(f.terms.scheduledArrival, report.at)} min late`;
        log(`  ${a.source.name} says ${f.id} ${what}  tx ${r.hash}`);
        actions.push({ type: "attest", flight: f.id, attestor: a.signer.publicKey, source: a.source.name, report, tx: r.hash });
      } catch (e) {
        log(`  ${a.source.name}: attest failed on ${f.id}: ${e.message}`);
      }
    }
    if (status.kind !== "Open") {
      log(`  ${f.id} is final: ${status.kind}${status.at ? ` (${minutesLate(f.terms.scheduledArrival, status.at)} min late)` : ""}`);
      actions.push({ type: "final", flight: f.id, status });
    } else if (t >= f.terms.scheduledArrival + cfg.oracleTimeoutSecs) {
      const r = await lf.voidFlight(payer, f.id);
      log(`  ${f.id} voided (attestors never agreed)  tx ${r.hash}`);
      actions.push({ type: "void", flight: f.id, tx: r.hash });
    }
  }

  // Settle every final flight that still has live policies.
  for (const id of await lf.flightIds()) {
    const f = await lf.flight(id);
    if (f.status.kind === "Open" || f.settled >= f.policies) continue;
    const r = await lf.settleFlight(payer, id);
    const total = BigInt(r.returnValue ?? 0);
    log(`  settled ${id}: $${fromUnits(total).toFixed(2)} sent to travelers  tx ${r.hash}`);
    actions.push({ type: "settle", flight: id, total: total.toString(), tx: r.hash });
  }
  return actions;
}
