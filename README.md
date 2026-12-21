# LateFee

**Your flight is late. You get paid by the minute.**

LateFee is flight delay cover on Stellar. A traveler buys cover before departure.
After a short grace period, every minute the flight is late adds to the payout, up
to a cap, and a cancellation pays the cap. Three independent attestors report the
landing time, and the contract pays only when two of them agree. Nobody files a
claim. If the attestors never agree, everyone gets the premium back.

> Work in progress for Stellar Hacks: Full Orbit. The full README, run
> instructions and testnet contract IDs are being added.

## Quick start

```bash
npm install
stellar contract build      # needs stellar-cli 30+
cargo test                  # contract tests
npm run test:js             # JS tests
npm run demo                # end-to-end on testnet with fresh keys (~9 minutes)
```
