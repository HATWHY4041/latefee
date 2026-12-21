import { Asset } from "@stellar/stellar-sdk";
import { configVal, i128, toUnits, u64, addr, fmtUsd } from "../lib/codec.mjs";
import { LateFeeClient, TokenClient } from "../lib/latefee.mjs";
import { chain, net, signer, wasm, log } from "./_common.mjs";

export const TOKEN_CODE = "TUSDC";

/**
 * Deploy a full LateFee instance: test dollar + faucet + LateFee, and seed the pool.
 *
 * keys.deployer and keys.issuer are throwaway keypairs used only here: the
 * deployer pays for the deployment and becomes the first underwriter; the
 * issuer creates the test dollar and hands its mint right to the faucet.
 * The operator (admin) and the attestors are given as public keys, so their
 * secret keys never need to be where the deployment runs.
 */
export async function deployInstance(keys, { adminPub, attestorPubs, poolDollars = 2000, faucetDollars = 100, quorum = 2, toleranceSecs = 300, oracleTimeoutSecs = 48 * 3600 } = {}) {
  const deployer = signer(keys.deployer);
  const issuer = signer(keys.issuer);
  const txs = {};

  log("Funding accounts with friendbot...");
  for (const pk of [keys.deployer.publicKey(), keys.issuer.publicKey(), adminPub, ...attestorPubs]) await chain.fund(pk);

  const asset = new Asset(TOKEN_CODE, keys.issuer.publicKey());
  log(`Deploying the ${TOKEN_CODE} asset contract...`);
  const tokenId = await chain.deployAssetContract(deployer, asset);
  const token = new TokenClient(chain, tokenId);

  log("Seed money for the pool...");
  await chain.trust(deployer, asset);
  txs.seedMint = (await token.mint(issuer, keys.deployer.publicKey(), toUnits(poolDollars))).hash;

  log("Uploading contract code...");
  const lfHash = await chain.uploadWasm(deployer, wasm("latefee"));
  const faucetHash = await chain.uploadWasm(deployer, wasm("faucet"));

  log("Creating the faucet and handing it the mint right...");
  const faucet = await chain.createContract(deployer, faucetHash, [
    addr(tokenId),
    i128(toUnits(faucetDollars)),
    u64(86_400),
  ]);
  txs.faucetCreate = faucet.hash;
  txs.faucetAdmin = (await token.setAdmin(issuer, faucet.contractId)).hash;

  log("Creating LateFee...");
  const cfg = {
    admin: adminPub,
    token: tokenId,
    attestors: attestorPubs,
    quorum,
    toleranceSecs,
    oracleTimeoutSecs,
  };
  const lfc = await chain.createContract(deployer, lfHash, [configVal(cfg)]);
  txs.latefeeCreate = lfc.hash;
  const lf = new LateFeeClient(chain, lfc.contractId);

  log(`Underwriting the pool with ${fmtUsd(toUnits(poolDollars))}...`);
  txs.poolDeposit = (await lf.deposit(deployer, toUnits(poolDollars))).hash;

  return {
    network: net.name,
    rpcUrl: net.rpcUrl,
    passphrase: net.passphrase,
    deployedAt: new Date().toISOString(),
    token: { code: TOKEN_CODE, issuer: keys.issuer.publicKey(), contract: tokenId },
    faucet: faucet.contractId,
    latefee: lfc.contractId,
    wasmHash: { latefee: lfHash.toString("hex"), faucet: faucetHash.toString("hex") },
    admin: adminPub,
    attestors: cfg.attestors,
    oracle: { quorum, toleranceSecs, oracleTimeoutSecs },
    txs,
  };
}
