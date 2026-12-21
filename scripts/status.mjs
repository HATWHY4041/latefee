// Print the pool and every flight of a deployed instance.
import { fmtUsd, minutesLate, payoutFor } from "../lib/codec.mjs";
import { LateFeeClient } from "../lib/latefee.mjs";
import { routeFor } from "../lib/routes.mjs";
import { chain, log, now, readDeployment } from "./_common.mjs";

const dep = readDeployment();
const lf = new LateFeeClient(chain, dep.latefee);
const pool = await lf.pool();
log(`LateFee ${dep.latefee}`);
log(`Pool: ${fmtUsd(pool.assets)} held, ${fmtUsd(pool.reserved)} reserved, ${fmtUsd(pool.assets - pool.reserved)} free`);
const t = now();
for (const f of await lf.flights()) {
  const r = routeFor(f.id);
  let state = f.status.kind;
  if (f.status.kind === "Landed") {
    const late = minutesLate(f.terms.scheduledArrival, f.status.at);
    state = `landed ${late} min late, pays ${fmtUsd(payoutFor(f.terms, late))} per policy`;
  } else if (f.status.kind === "Open") {
    state = t < f.terms.salesClose ? "on sale" : "waiting for attestors";
  }
  log(`  ${f.id}  ${r.label}  ${f.policies} policies  ${state}`);
}
