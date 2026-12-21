# AGENTS.md

How to build, test and run LateFee (for humans and coding agents).

- Toolchain: Node 20+, Rust stable with `wasm32v1-none`, stellar-cli 30.1.0+.
- Install: `npm install`
- Build contracts: `stellar contract build`
- Test contracts: `cargo test` (contracts/latefee, contracts/faucet)
- Test JS: `npm run test:js`
- End-to-end on testnet, fresh keys, no setup: `npm run demo` (about 9 minutes; prints every tx link and writes deployments/demo-latest.json)
- Web app: `npm run web` (reads deployments/testnet.json)

Layout: `contracts/` Soroban contracts, `lib/` shared JS (encoding, RPC client,
keeper, attestor sources), `scripts/` CLI entry points, `web/` Vite app,
`api/keeper.mjs` hosted keeper endpoint.

Env vars (all optional except for the keeper): `LATEFEE_RPC_URL`,
`LATEFEE_NETWORK_PASSPHRASE`, `LATEFEE_FRIENDBOT_URL`, `LATEFEE_ADMIN_SECRET`,
`LATEFEE_ATTESTOR1_SECRET`, `LATEFEE_ATTESTOR2_SECRET`, `LATEFEE_ATTESTOR3_SECRET`,
`LATEFEE_SOURCES` (default `simulated,simulated,simulated-faulty`),
`AVIATIONSTACK_KEY`, `OPENSKY_TOKEN`.
