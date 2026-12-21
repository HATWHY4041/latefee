# DoraHacks BUIDL text (Stellar Hacks: Full Orbit)

Copy these fields into the BUIDL form.

**Name:** LateFee

**Tagline (one line):** Flight delay cover that pays by the minute, settled on Stellar with no claim forms.

**Links**
- GitHub: https://github.com/HATWHY4041/latefee
- Live app (testnet): https://latefee-flame.vercel.app
- LateFee contract (testnet): CALFGUG2HOA64QDB5SEIMJX552TSJID7VUW7UVDH3ISKB4Y2TQLYFAEZ
- End-to-end proof run with every tx hash: https://github.com/HATWHY4041/latefee/blob/main/deployments/demo-latest.json

**Description**

Your flight is late. You get paid by the minute.

Delay cover today pays one fixed amount after a fixed threshold ("$100 if you're 3+ hours late"), and often needs a claim. A 2 hour 55 minute delay pays nothing. LateFee turns delay cover into a meter: buy $3 of cover, and after a 15 minute grace period every full minute late pays $0.50, up to $60. A cancellation pays the cap. The money lands in your wallet when the flight is final. Nobody files a claim.

How it works on Stellar:
- **Soroban contract** with an underwriting pool. Anyone can deposit and earn the premiums. Every policy reserves its full cap when it's sold, so the pool never sells cover it can't pay and reserved money can't be withdrawn.
- **Quorum oracle with a tolerance window.** Three attestors report the landing time from different feeds. A flight is final only when 2 of 3 agree within 5 minutes; the contract takes the median. One of our attestors is deliberately faulty (it always says "on time") to show that a single bad feed can't move money.
- **Fail-safe refunds.** If the attestors never agree before the oracle deadline, anyone can void the flight and every traveler gets the premium back.
- **Permissionless settlement.** settle_flight() pays every policy of a final flight in one call, and money only ever goes to the policy holder.
- **Test-dollar faucet** contract that is the admin of the test dollar's Stellar Asset Contract, so no server holds a mint key.
- **Web app** with a live departures board and a ticking meter. Try it with a throwaway test wallet in one click, or connect Freighter.
- **Hosted keeper** (attest, settle, void, list demo flights) runs as a serverless function, woken every 15 minutes.

Who it's for: travelers who want a fair payout for the delay they actually had, and underwriters who want a transparent, fully reserved pool. Airlines, travel apps and card issuers could embed it at checkout.

**What's done and what's simulated**
- Contracts: 19 LateFee tests + 1 faucet test. JS tests for encoding, payout maths and quorum.
- `npm run demo` runs the whole flow on testnet with fresh keys in about 9 minutes (one late flight paid by the minute, one cancelled flight paid the cap, the faulty attestor outvoted). The latest run's transactions are in deployments/demo-latest.json.
- Flight data for the demo flights is simulated, deterministic from the flight id. Adapters for OpenSky (ADS-B) and Aviationstack are included but were not tested against live data for this submission.
- Testnet only, not audited.

**How to run:** see "How to run" in the README (`npm install && stellar contract build && npm run demo`).

**Tech:** Soroban (soroban-sdk 30), Stellar Asset Contracts, contract constructors and events, @stellar/stellar-sdk, Vite, Freighter, Vercel.
