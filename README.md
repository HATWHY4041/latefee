# ⏱ LateFee

**Your flight is late. You get paid by the minute.**

LateFee is flight delay cover on Stellar. You buy cover before you fly. After a
short grace period, every minute your flight is late adds to your payout, up to a
cap, and a cancellation pays the cap. Three independent attestors report the
landing time, and the contract pays only when two of them agree. Nobody files a
claim. If the attestors never agree, everyone gets their premium back.

Built for **Stellar Hacks: Full Orbit** (December 2026).

- **Live app (testnet):** https://latefee-flame.vercel.app (press **Try with a test wallet**, no install needed)
- **Contracts on testnet:** see [`deployments/testnet.json`](deployments/testnet.json)
- **End-to-end proof run:** see [`deployments/demo-latest.json`](deployments/demo-latest.json) (every transaction hash, produced by `npm run demo` in GitHub Actions)

---

## Why

Flight delay cover exists, but it pays one fixed amount ("$100 if you're 3+ hours
late") and often needs a claim. A 2 hour 55 minute delay pays nothing. A 20 minute
delay that costs you a connection pays nothing.

LateFee turns delay cover into a **meter**:

| You buy | It pays |
| --- | --- |
| $3 cover | nothing for the first 15 minutes late |
| | then $0.50 for every full minute after that |
| | up to $60 (also paid if the flight is cancelled) |

So 47 minutes late pays (47 − 15) × $0.50 = **$16**, straight into your wallet.

## What is new

1. **Per-minute payouts.** Delay cover that scales with the delay, not a cliff at a
   fixed threshold. The contract computes `min(cap, (minutes_late − grace) × rate)`.
2. **Quorum oracle with a tolerance window.** Each attestor reads a different feed.
   A flight is final only when a majority of attestors agree on the landing time
   within a tolerance (5 minutes on the hosted instance). The contract uses the
   median of the agreeing reports. One bad feed (we run one on purpose that always
   says "on time") can't move money.
3. **Fail-safe refunds.** If the attestors never agree before the oracle deadline,
   anyone can void the flight and every traveler gets the premium back.
4. **Fully reserved pool.** Underwriters deposit into one pool and earn every
   premium. Each policy reserves its full cap when it is sold, so the pool never
   sells cover it can't pay, and reserved money can't be withdrawn.
5. **No claims, no admin payout button.** Settlement is a public call that anyone
   (normally the keeper) can make, and money only ever goes to the policy holder.

I searched GitHub and the DoraHacks entries I could find for flight delay cover on
Stellar/Soroban and found none. Etherisc built fixed-tier flight delay cover on
Ethereum years ago, and companies like AirHelp sell fixed-amount delay cover. The
per-minute meter, the tolerance quorum and the fully reserved pool are LateFee's
own design.

## How it works

```
 traveler ──buy()──▶ ┌──────────────────────────┐ ◀──deposit()── underwriters
                     │   LateFee (Soroban)      │
                     │  pool: assets / reserved │
 operator ─list_flight()─▶ flights + terms      │
                     │                          │
 attestor 1 ─attest()─▶  reports per flight     │──settle()──▶ traveler's wallet
 attestor 2 ─attest()─▶  2 of 3 within 5 min?   │   (per-minute payout,
 attestor 3 ─attest()─▶  -> median landing time │    cap, or refund)
                     └──────────────────────────┘
        keeper (anyone) calls settle_flight() once a flight is final
```

### Contracts

| Contract | What it does |
| --- | --- |
| [`contracts/latefee`](contracts/latefee/src/lib.rs) | Pool, flights, policies, attestor quorum, settlement, refunds |
| [`contracts/faucet`](contracts/faucet/src/lib.rs) | Hands out the test dollar (TUSDC): the faucet is the admin of the test dollar's Stellar Asset Contract, so no server holds a mint key |

Main LateFee calls:

| Call | Who | Notes |
| --- | --- | --- |
| `deposit(provider, amount)` / `withdraw(provider, shares)` | anyone | shares of the pool; only free capital can leave |
| `list_flight(flight, terms)` | operator | premium, rate per minute, grace minutes, cap, sales close, scheduled arrival |
| `buy(holder, flight)` | traveler | takes the premium, reserves the cap, returns the policy id |
| `attest(attestor, flight, Arrived(t) \| Cancelled)` | attestors | only after sales close, never a landing time in the future, one report each |
| `void_flight(flight)` | anyone | after `scheduled_arrival + oracle_timeout` with no consensus |
| `settle(policy)` / `settle_flight(flight)` | anyone | pays the holder the per-minute amount, the cap, or the refund |
| `quote(flight, minutes_late)` | read | what one policy would pay |

Every state change emits an event (`flight_listed`, `cover_bought`, `attested`,
`flight_final`, `paid`, `refunded`, `deposit`, `withdraw`).

### Off-chain parts

| Part | Where |
| --- | --- |
| Shared JS client and encoding | [`lib/`](lib) |
| Attestor data sources | [`lib/sources.mjs`](lib/sources.mjs): `simulated` (deterministic demo data), `simulated-faulty` (always says "on time"), `opensky` (ADS-B arrivals) and `aviationstack` (airline data) |
| Keeper (attest, settle, void, list demo flights) | [`lib/keeper.mjs`](lib/keeper.mjs), run by `npm run keeper` or the hosted `/api/keeper` |
| Web app | [`web/`](web): departures board with a live meter, buy cover, faucet, pool deposits. Works with Freighter, or with a throwaway test wallet kept in the browser |
| Hosted keeper | [`api/keeper.mjs`](api/keeper.mjs) on Vercel, woken every 15 minutes by [`.github/workflows/keeper.yml`](.github/workflows/keeper.yml) and while the site is open |

## Honest status

- **Testnet only, test dollars only.**
- **Flight data on the hosted instance is simulated.** The demo flights (LF101, LF102, …)
  get a deterministic outcome from their id, and each attestor sees it with its own
  small jitter. Attestor 3 is deliberately faulty and always reports "on time", to
  show the quorum at work. The `opensky` and `aviationstack` adapters are written
  but were **not** tested against live data for this submission.
- The operator sets prices by hand. Risk-based pricing per route is future work.
- Not audited.

## How to run

You need Node 20+, Rust with the `wasm32v1-none` target, and
[stellar-cli](https://developers.stellar.org/docs/tools/cli) 30.1.0 or newer.

```bash
git clone https://github.com/HATWHY4041/latefee && cd latefee
npm install
stellar contract build        # builds target/wasm32v1-none/release/{latefee,faucet}.wasm
cargo test                    # 20 contract tests
npm run test:js               # JS encoding, payout and quorum tests
npm run demo                  # ONE COMMAND: full end-to-end run on testnet (~9 minutes)
```

`npm run demo` uses fresh throwaway keys and needs no setup. It:

1. deploys the test dollar, the faucet and LateFee, and seeds the pool,
2. has a traveler claim test dollars and buy cover on two flights,
3. waits for DEMO1 to land 5 minutes late while DEMO2 is cancelled,
4. lets three attestors report (the faulty one first, so you can watch it get outvoted),
5. settles both flights and prints the payouts and every transaction link.

Other commands:

```bash
npm run deploy     # deploy the long-running instance -> deployments/testnet.json
npm run status     # pool and flights of deployments/testnet.json
npm run keeper     # one keeper pass (needs LATEFEE_ADMIN_SECRET, LATEFEE_ATTESTOR{1,2,3}_SECRET)
npm run web        # the web app at http://localhost:5173 (uses deployments/testnet.json)
```

No secrets are in this repository. The hosted instance's operator and attestor
public keys are in [`config/testnet.public.json`](config/testnet.public.json);
their secret keys exist only in the hosting environment's settings.

## License

MIT
