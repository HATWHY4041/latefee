// Deploy the long-running testnet instance (test dollar, faucet, LateFee, seeded pool).
//   npm run deploy                 -> deployments/testnet.json
// The deployer and the token issuer are throwaway keys made for this run.
// The operator and attestor public keys come from config/testnet.public.json, so
// no secret key is needed here. If LATEFEE_ADMIN_SECRET is set, the first demo
// flights are listed too; otherwise the keeper lists them on its first run.
import fs from "node:fs";
import path from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import { LateFeeClient } from "../lib/latefee.mjs";
import { ROOT, chain, log, now, signer, writeDeployment } from "./_common.mjs";
import { deployInstance } from "./_instance.mjs";
import { ensureUpcomingFlights } from "./_flights.mjs";

const name = process.env.LATEFEE_DEPLOYMENT || "testnet";
const pub = JSON.parse(fs.readFileSync(path.join(ROOT, "config", `${name}.public.json`), "utf8"));
const keys = { deployer: Keypair.random(), issuer: Keypair.random() };

const dep = await deployInstance(keys, {
  adminPub: pub.admin,
  attestorPubs: pub.attestors,
  poolDollars: 2000,
});
if (process.env.LATEFEE_ADMIN_SECRET) {
  const admin = signer(Keypair.fromSecret(process.env.LATEFEE_ADMIN_SECRET.trim()));
  log("Listing demo flights...");
  dep.firstFlights = await ensureUpcomingFlights(new LateFeeClient(chain, dep.latefee), admin, now());
}
const p = writeDeployment(name, dep);
log(`\nLateFee is live on ${dep.network}.`);
log(`  LateFee contract: ${dep.latefee}  ${chain.contractUrl(dep.latefee)}`);
log(`  Faucet contract:  ${dep.faucet}`);
log(`  Test dollar:      ${dep.token.contract}`);
log(`Saved to ${path.relative(ROOT, p)}`);
