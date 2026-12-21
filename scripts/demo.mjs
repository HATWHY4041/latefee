// One command, end to end, on Stellar testnet, with fresh keys:
//   npm run demo
// 1. deploys a fresh LateFee instance (test dollar, faucet, LateFee, pool)
// 2. a traveler gets test dollars from the faucet and buys cover on two flights
// 3. DEMO1 lands 5 minutes late; DEMO2 is cancelled
// 4. three attestors report; one is faulty and always says "on time"
// 5. the contract waits for 2 matching reports, then pays by the minute
// Takes about 9 minutes because the flight has to actually "land".
import fs from "node:fs";
import path from "node:path";
import { Asset } from "@stellar/stellar-sdk";
import { fmtUsd, minutesLate } from "../lib/codec.mjs";
import { FaucetClient, LateFeeClient, TokenClient } from "../lib/latefee.mjs";
import { keeperPass } from "../lib/keeper.mjs";
import { simulatedSource } from "../lib/sources.mjs";
import { ROOT, chain, loadKeys, log, now, signer, sleep, writeDeployment } from "./_common.mjs";
import { deployInstance } from "./_instance.mjs";
import { makeTerms } from "./_flights.mjs";

const runName = `demo-${new Date().toISOString().replace(/[:.]/g, "-")}`;
const keys = loadKeys(runName, ["deployer", "issuer", "admin", "attestor1", "attestor2", "attestor3", "traveler"]);
const proof = { run: runName, steps: [] };
const step = (what, hash) => {
  proof.steps.push({ what, tx: hash, url: hash ? chain.txUrl(hash) : undefined });
  log(`- ${what}${hash ? `\n    ${chain.txUrl(hash)}` : ""}`);
};

log("== 1. Deploy a fresh LateFee instance on testnet ==");
const dep = await deployInstance(keys, {
  adminPub: keys.admin.publicKey(),
  attestorPubs: [keys.attestor1, keys.attestor2, keys.attestor3].map((k) => k.publicKey()),
  poolDollars: 300,
  toleranceSecs: 120,
  oracleTimeoutSecs: 3600,
});
Object.assign(proof, { latefee: dep.latefee, faucet: dep.faucet, token: dep.token.contract, deployTxs: dep.txs });
const lf = new LateFeeClient(chain, dep.latefee);
const token = new TokenClient(chain, dep.token.contract);
const admin = signer(keys.admin);
const traveler = signer(keys.traveler);

log("\n== 2. Traveler gets test dollars and buys cover ==");
await chain.fund(keys.traveler.publicKey());
step("traveler adds a trustline to the test dollar", (await chain.trust(traveler, new Asset(dep.token.code, dep.token.issuer))).hash);
step("traveler claims $100 from the faucet", (await new FaucetClient(chain, dep.faucet).claim(traveler)).hash);

const t0 = now();
const demoTerms = { premium: 1, ratePerMin: 0.5, graceMins: 1, cap: 10 };
const terms1 = makeTerms(t0, { salesOpenMins: 2, flightMins: 0.5, ...demoTerms });
const terms2 = makeTerms(t0, { salesOpenMins: 2, flightMins: 0.5, ...demoTerms });
step("operator lists DEMO1 ($1 cover, $0.50 a minute after 1 minute, $10 cap)", (await lf.listFlight(admin, "DEMO1", terms1)).hash);
step("operator lists DEMO2 (same terms)", (await lf.listFlight(admin, "DEMO2", terms2)).hash);
const b1 = await lf.buy(traveler, "DEMO1");
step(`traveler buys policy #${b1.returnValue} on DEMO1`, b1.hash);
const b2 = await lf.buy(traveler, "DEMO2");
step(`traveler buys policy #${b2.returnValue} on DEMO2`, b2.hash);
const before = await token.balance(keys.traveler.publicKey());
log(`  traveler balance: ${fmtUsd(before)}`);

// DEMO1 lands 5 minutes late. DEMO2 is cancelled.
const meta = {
  DEMO1: { id: "DEMO1", simulate: { delayMins: 5 } },
  DEMO2: { id: "DEMO2", simulate: { cancelled: true } },
};
// Faulty attestor goes first, so you can watch the contract ignore it.
const attestors = [
  { signer: signer(keys.attestor3), source: simulatedSource(2, { faulty: true }) },
  { signer: signer(keys.attestor1), source: simulatedSource(0) },
  { signer: signer(keys.attestor2), source: simulatedSource(1) },
];
const landing = terms1.scheduledArrival + 5 * 60 + 75;

log("\n== 3. Wait for the flights, then let the attestors report ==");
while (true) {
  const t = now();
  const actions = await keeperPass({ lf, attestors, payer: admin, metaFor: (id) => meta[id] ?? { id }, log: (m) => log(m) });
  for (const a of actions) if (a.tx) proof.steps.push({ what: a.type, flight: a.flight, source: a.source, tx: a.tx, url: chain.txUrl(a.tx) });
  const f1 = await lf.flight("DEMO1");
  const f2 = await lf.flight("DEMO2");
  if (f1.status.kind !== "Open" && f2.status.kind !== "Open" && f1.settled === f1.policies && f2.settled === f2.policies) break;
  const wait = Math.max(0, landing - t);
  log(`  ...DEMO1 is still in the air (lands in about ${Math.ceil(wait / 60)} min)`);
  await sleep(20_000);
}

log("\n== 4. Result ==");
const f1 = await lf.flight("DEMO1");
const late = minutesLate(f1.terms.scheduledArrival, f1.status.at);
const p1 = await lf.policy(Number(b1.returnValue));
const p2 = await lf.policy(Number(b2.returnValue));
const after = await token.balance(keys.traveler.publicKey());
const reports = await lf.reports("DEMO1");
log(`DEMO1 landed ${late} minutes late (quorum of 2 attestors; the "on time" feed was outvoted).`);
for (const [who, r] of Object.entries(reports)) {
  log(`  ${who.slice(0, 6)}… reported ${r.kind === "Arrived" ? `${minutesLate(f1.terms.scheduledArrival, r.at)} min late` : r.kind}`);
}
log(`Policy #${p1.id} paid ${fmtUsd(p1.amount)} (${late} min - 1 min grace) x $0.50.`);
log(`Policy #${p2.id} paid ${fmtUsd(p2.amount)} because DEMO2 was cancelled (full cap).`);
log(`Traveler balance: ${fmtUsd(before)} -> ${fmtUsd(after)}. No claim was filed.`);
Object.assign(proof, {
  result: {
    demo1MinutesLate: late,
    demo1Paid: p1.amount.toString(),
    demo2Paid: p2.amount.toString(),
    travelerBefore: before.toString(),
    travelerAfter: after.toString(),
  },
  finishedAt: new Date().toISOString(),
});
const out = writeDeployment("demo-latest", proof);
log(`\nEvery transaction is listed in ${path.relative(ROOT, out)}`);
