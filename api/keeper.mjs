// Vercel serverless keeper: GET /api/keeper runs one keeper pass on the hosted
// testnet instance. It is safe to call from anywhere: it can only report what
// the attestors' sources say, settle final flights and list demo flights.
// Secret keys come from env vars LATEFEE_ADMIN_SECRET, LATEFEE_ATTESTOR{1,2,3}_SECRET.
import { Keypair } from "@stellar/stellar-sdk";
import dep from "../deployments/testnet.json" with { type: "json" };
import { Chain, keypairSigner, networkFrom } from "../lib/chain.mjs";
import { LateFeeClient } from "../lib/latefee.mjs";
import { keeperPass } from "../lib/keeper.mjs";
import { sourceByName } from "../lib/sources.mjs";
import { ensureUpcomingFlights } from "../scripts/_flights.mjs";

export default async function handler(req, res) {
  const env = process.env;
  const need = ["ADMIN", "ATTESTOR1", "ATTESTOR2", "ATTESTOR3"].map((r) => `LATEFEE_${r}_SECRET`);
  if (need.some((k) => !env[k])) {
    res.status(503).json({ ok: false, error: "keeper keys are not configured" });
    return;
  }
  const net = networkFrom(env);
  const chain = new Chain(net);
  const lf = new LateFeeClient(chain, dep.latefee);
  const sign = (k) => keypairSigner(Keypair.fromSecret(env[k].trim()), net.passphrase);
  const sources = (env.LATEFEE_SOURCES || "simulated,simulated,simulated-faulty").split(",");
  const attestors = [1, 2, 3].map((n, i) => ({
    signer: sign(`LATEFEE_ATTESTOR${n}_SECRET`),
    source: sourceByName(sources[i]?.trim(), i, env),
  }));
  const lines = [];
  const log = (m) => lines.push(m);
  try {
    const actions = await keeperPass({ lf, attestors, payer: sign("LATEFEE_ADMIN_SECRET"), metaFor: (id) => ({ id }), log });
    const listed = await ensureUpcomingFlights(lf, sign("LATEFEE_ADMIN_SECRET"), Math.floor(Date.now() / 1000), { log });
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({ ok: true, actions: actions.length, listed: listed.length, log: lines });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message, log: lines });
  }
}
