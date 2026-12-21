// One keeper run against a deployed instance: attestors report, final flights
// settle, stuck flights are voided, and new demo flights are listed.
//   npm run keeper
// Needs LATEFEE_ADMIN_SECRET and LATEFEE_ATTESTOR{1,2,3}_SECRET (or .keys/testnet.json).
// LATEFEE_SOURCES picks each attestor's data source (default: simulated,simulated,simulated-faulty).
import { LateFeeClient } from "../lib/latefee.mjs";
import { keeperPass } from "../lib/keeper.mjs";
import { sourceByName } from "../lib/sources.mjs";
import { chain, loadKeys, log, now, readDeployment, signer } from "./_common.mjs";
import { ensureUpcomingFlights } from "./_flights.mjs";

import fs from "node:fs";
import { deploymentPath } from "./_common.mjs";

const name = process.env.LATEFEE_DEPLOYMENT || "testnet";
if (!fs.existsSync(deploymentPath(name))) {
  log(`No ${name} deployment yet; nothing to keep.`);
  process.exit(0);
}
const dep = readDeployment(name);
const keys = loadKeys(name, ["admin", "attestor1", "attestor2", "attestor3"]);
const lf = new LateFeeClient(chain, dep.latefee);
const sourceNames = (process.env.LATEFEE_SOURCES || "simulated,simulated,simulated-faulty").split(",");
const attestors = [keys.attestor1, keys.attestor2, keys.attestor3].map((kp, i) => ({
  signer: signer(kp),
  source: sourceByName(sourceNames[i]?.trim(), i),
}));

log(`Keeper run on ${dep.latefee} at ${new Date().toISOString()}`);
const actions = await keeperPass({
  lf,
  attestors,
  payer: signer(keys.admin),
  metaFor: (id) => ({ id }),
});
if (process.env.LATEFEE_ROLL_FLIGHTS !== "0") {
  await ensureUpcomingFlights(lf, signer(keys.admin), now());
}
log(`Done: ${actions.length} action(s).`);
