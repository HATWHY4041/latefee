import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import { Chain, keypairSigner, networkFrom } from "../lib/chain.mjs";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const WASM_DIR = path.join(ROOT, "target", "wasm32v1-none", "release");
export const net = networkFrom(process.env);
export const chain = new Chain(net);

export function wasm(name) {
  const p = path.join(WASM_DIR, `${name}.wasm`);
  if (!fs.existsSync(p)) {
    throw new Error(`${p} not found. Build the contracts first: stellar contract build`);
  }
  return fs.readFileSync(p);
}

export const signer = (kp) => keypairSigner(kp, net.passphrase);

/** Keys from env (CI) or from .keys/<name>.json, created if missing. */
export function loadKeys(name, roles) {
  const fromEnv = {};
  let allInEnv = true;
  for (const r of roles) {
    const v = process.env[`LATEFEE_${r.toUpperCase()}_SECRET`];
    if (v) fromEnv[r] = Keypair.fromSecret(v.trim());
    else allInEnv = false;
  }
  if (allInEnv) return fromEnv;
  const file = path.join(ROOT, ".keys", `${name}.json`);
  let saved = {};
  if (fs.existsSync(file)) saved = JSON.parse(fs.readFileSync(file, "utf8"));
  const out = {};
  for (const r of roles) {
    if (fromEnv[r]) out[r] = fromEnv[r];
    else {
      saved[r] ??= Keypair.random().secret();
      out[r] = Keypair.fromSecret(saved[r]);
    }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(saved, null, 2), { mode: 0o600 });
  return out;
}

export function deploymentPath(name) {
  return path.join(ROOT, "deployments", `${name}.json`);
}

export function readDeployment(name = process.env.LATEFEE_DEPLOYMENT || "testnet") {
  const p = deploymentPath(name);
  if (!fs.existsSync(p)) throw new Error(`No deployment at ${p}. Run npm run deploy first.`);
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

export function writeDeployment(name, data) {
  const p = deploymentPath(name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(data, null, 2) + "\n");
  return p;
}

export const now = () => Math.floor(Date.now() / 1000);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const log = (...a) => console.log(...a);
