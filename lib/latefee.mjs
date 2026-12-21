// High-level client for the LateFee and faucet contracts.
import {
  addr,
  arrivedVal,
  cancelledVal,
  decodeFlight,
  decodePolicy,
  decodeReport,
  decodeStatus,
  i128,
  sym,
  termsVal,
  u64,
} from "./codec.mjs";

export class LateFeeClient {
  /** @param {import("./chain.mjs").Chain} chain */
  constructor(chain, contractId) {
    this.chain = chain;
    this.id = contractId;
  }

  // ----- reads -----
  async config() {
    const c = await this.chain.read(this.id, "config");
    return {
      admin: c.admin,
      token: c.token,
      attestors: c.attestors,
      quorum: Number(c.quorum),
      toleranceSecs: Number(c.tolerance_secs),
      oracleTimeoutSecs: Number(c.oracle_timeout_secs),
    };
  }

  async pool() {
    const p = await this.chain.read(this.id, "pool");
    return { assets: BigInt(p.assets), reserved: BigInt(p.reserved), totalShares: BigInt(p.total_shares) };
  }

  async sharesOf(who) {
    return BigInt(await this.chain.read(this.id, "shares_of", [addr(who)]));
  }

  async flightIds() {
    return (await this.chain.read(this.id, "flights")).map(String);
  }

  async flight(id) {
    return decodeFlight(await this.chain.read(this.id, "flight", [sym(id)]));
  }

  async flights() {
    const ids = await this.flightIds();
    return Promise.all(ids.map((id) => this.flight(id)));
  }

  async policy(id) {
    return decodePolicy(await this.chain.read(this.id, "policy", [u64(id)]));
  }

  async policiesOf(who) {
    const ids = await this.chain.read(this.id, "policies_of", [addr(who)]);
    return Promise.all(ids.map((id) => this.policy(Number(id))));
  }

  /** Map of attestor address -> {kind, at?} */
  async reports(flightId) {
    const m = await this.chain.read(this.id, "reports", [sym(flightId)]);
    const out = {};
    // scValToNative turns a Map with address keys into a plain object
    for (const [k, v] of Object.entries(m ?? {})) out[k] = decodeReport(v);
    return out;
  }

  async quote(flightId, minutesLate) {
    return BigInt(await this.chain.read(this.id, "quote", [sym(flightId), u64(minutesLate)]));
  }

  // ----- writes -----
  listFlight(admin, flightId, terms) {
    return this.chain.invoke(admin, this.id, "list_flight", [sym(flightId), termsVal(terms)]);
  }

  deposit(signer, amount) {
    return this.chain.invoke(signer, this.id, "deposit", [addr(signer.publicKey), i128(amount)]);
  }

  withdraw(signer, shares) {
    return this.chain.invoke(signer, this.id, "withdraw", [addr(signer.publicKey), i128(shares)]);
  }

  buy(signer, flightId) {
    return this.chain.invoke(signer, this.id, "buy", [addr(signer.publicKey), sym(flightId)]);
  }

  async attest(signer, flightId, report) {
    const val = report.kind === "Cancelled" ? cancelledVal() : arrivedVal(report.at);
    const r = await this.chain.invoke(signer, this.id, "attest", [addr(signer.publicKey), sym(flightId), val]);
    return { ...r, status: decodeStatus(r.returnValue) };
  }

  voidFlight(signer, flightId) {
    return this.chain.invoke(signer, this.id, "void_flight", [sym(flightId)]);
  }

  settle(signer, policyId) {
    return this.chain.invoke(signer, this.id, "settle", [u64(policyId)]);
  }

  settleFlight(signer, flightId) {
    return this.chain.invoke(signer, this.id, "settle_flight", [sym(flightId)]);
  }
}

export class TokenClient {
  constructor(chain, contractId) {
    this.chain = chain;
    this.id = contractId;
  }
  async balance(who) {
    try {
      return BigInt(await this.chain.read(this.id, "balance", [addr(who)]));
    } catch {
      return 0n; // no trustline yet
    }
  }
  /** False if a classic account has no trustline for this asset yet. */
  async hasTrust(who) {
    try {
      await this.chain.read(this.id, "balance", [addr(who)]);
      return true;
    } catch {
      return false;
    }
  }
  mint(adminSigner, to, amount) {
    return this.chain.invoke(adminSigner, this.id, "mint", [addr(to), i128(amount)]);
  }
  setAdmin(adminSigner, newAdmin) {
    return this.chain.invoke(adminSigner, this.id, "set_admin", [addr(newAdmin)]);
  }
}

export class FaucetClient {
  constructor(chain, contractId) {
    this.chain = chain;
    this.id = contractId;
  }
  claim(signer) {
    return this.chain.invoke(signer, this.id, "claim", [addr(signer.publicKey)]);
  }
}
