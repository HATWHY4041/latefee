// Thin network layer over Stellar RPC. Works in Node 20+ and in the browser.
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  rpc,
} from "@stellar/stellar-sdk";
import { native } from "./codec.mjs";

export const TESTNET = {
  name: "testnet",
  rpcUrl: "https://soroban-testnet.stellar.org",
  passphrase: Networks.TESTNET,
  friendbot: "https://friendbot.stellar.org",
  explorer: "https://stellar.expert/explorer/testnet",
};

export function networkFrom(env = {}) {
  return {
    ...TESTNET,
    rpcUrl: env.LATEFEE_RPC_URL || TESTNET.rpcUrl,
    passphrase: env.LATEFEE_NETWORK_PASSPHRASE || TESTNET.passphrase,
    friendbot: env.LATEFEE_FRIENDBOT_URL || TESTNET.friendbot,
  };
}

/** A signer that holds a secret key (scripts, keeper). */
export function keypairSigner(kp, passphrase) {
  return {
    publicKey: kp.publicKey(),
    async sign(tx) {
      tx.sign(kp);
      return tx;
    },
    passphrase,
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Chain {
  constructor(net) {
    this.net = net;
    this.server = new rpc.Server(net.rpcUrl, { allowHttp: net.rpcUrl.startsWith("http://") });
  }

  txUrl(hash) {
    return `${this.net.explorer}/tx/${hash}`;
  }

  contractUrl(id) {
    return `${this.net.explorer}/contract/${id}`;
  }

  /** Create and fund an account on testnet. Safe to call on a funded account. */
  async fund(publicKey) {
    try {
      await this.server.getAccount(publicKey);
      return false; // already exists
    } catch {
      /* not found: fund it */
    }
    const res = await fetch(`${this.net.friendbot}/?addr=${encodeURIComponent(publicKey)}`);
    if (!res.ok) {
      const body = await res.text();
      if (!body.includes("createAccountAlreadyExist")) {
        throw new Error(`friendbot failed for ${publicKey}: ${res.status} ${body.slice(0, 200)}`);
      }
    }
    // wait until RPC sees it
    for (let i = 0; i < 20; i++) {
      try {
        await this.server.getAccount(publicKey);
        return true;
      } catch {
        await sleep(1500);
      }
    }
    throw new Error(`account ${publicKey} not visible after funding`);
  }

  /**
   * Build, simulate (for Soroban ops), sign and submit one operation.
   * Returns { hash, returnValue } where returnValue is decoded to JS.
   */
  async submit(signer, op, { soroban = true, memo } = {}) {
    const source = await this.server.getAccount(signer.publicKey);
    let tx = new TransactionBuilder(source, {
      fee: soroban ? "1000000" : BASE_FEE,
      networkPassphrase: this.net.passphrase,
    })
      .addOperation(op)
      .setTimeout(120);
    if (memo) tx = tx.addMemo(memo);
    tx = tx.build();
    if (soroban) tx = await this.server.prepareTransaction(tx);
    tx = await signer.sign(tx);
    const sent = await this.server.sendTransaction(tx);
    if (sent.status === "ERROR") {
      throw new Error(`send failed: ${JSON.stringify(sent.errorResult ?? sent).slice(0, 400)}`);
    }
    const hash = sent.hash;
    for (let i = 0; i < 60; i++) {
      const r = await this.server.getTransaction(hash);
      if (r.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        return {
          hash,
          returnValue: r.returnValue ? native(r.returnValue) : undefined,
          rawReturn: r.returnValue,
        };
      }
      if (r.status === rpc.Api.GetTransactionStatus.FAILED) {
        throw new Error(`transaction ${hash} failed (${this.txUrl(hash)})`);
      }
      await sleep(1000);
    }
    throw new Error(`transaction ${hash} not confirmed in time`);
  }

  /** Call a contract method as a transaction. */
  invoke(signer, contractId, method, args = []) {
    return this.submit(signer, new Contract(contractId).call(method, ...args));
  }

  /** Read-only call through simulation. Returns decoded JS (or the raw ScVal with raw=true). */
  async read(contractId, method, args = [], { raw = false } = {}) {
    // Simulation does not need a real, funded source account.
    const source = new Account(Keypair.random().publicKey(), "0");
    const tx = new TransactionBuilder(source, {
      fee: BASE_FEE,
      networkPassphrase: this.net.passphrase,
    })
      .addOperation(new Contract(contractId).call(method, ...args))
      .setTimeout(30)
      .build();
    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      throw new Error(`${method} failed: ${sim.error}`);
    }
    const rv = sim.result?.retval;
    return raw ? rv : rv ? native(rv) : undefined;
  }

  async uploadWasm(signer, wasmBytes) {
    const { returnValue } = await this.submit(signer, Operation.uploadContractWasm({ wasm: wasmBytes }));
    return Buffer.from(returnValue);
  }

  async createContract(signer, wasmHash, constructorArgs = []) {
    const { returnValue, hash } = await this.submit(
      signer,
      Operation.createCustomContract({
        address: new Address(signer.publicKey),
        wasmHash,
        constructorArgs,
      })
    );
    return { contractId: returnValue, hash };
  }

  /** Deploy the Stellar Asset Contract for a classic asset (idempotent). */
  async deployAssetContract(signer, asset) {
    const id = asset.contractId(this.net.passphrase);
    try {
      await this.submit(signer, Operation.createStellarAssetContract({ asset }));
    } catch (e) {
      // Already deployed is fine.
      try {
        await this.read(id, "symbol");
      } catch {
        throw e;
      }
    }
    return id;
  }

  async trust(signer, asset) {
    return this.submit(signer, Operation.changeTrust({ asset }), { soroban: false });
  }
}

export { Asset, Keypair };
