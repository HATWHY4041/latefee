import test from "node:test";
import assert from "node:assert/strict";
import { payoutFor, pickConsensus, minutesLate, UNIT, termsVal, native } from "./codec.mjs";
import { simulatedSource, simulatedTruth } from "./sources.mjs";

const terms = {
  scheduledArrival: 1_000_000,
  salesClose: 990_000,
  premium: 3n * UNIT,
  ratePerMin: UNIT / 2n,
  graceMins: 15,
  cap: 60n * UNIT,
};

test("payout curve matches the contract", () => {
  assert.equal(payoutFor(terms, 0), 0n);
  assert.equal(payoutFor(terms, 15), 0n);
  assert.equal(payoutFor(terms, 16), UNIT / 2n);
  assert.equal(payoutFor(terms, 47), 16n * UNIT);
  assert.equal(payoutFor(terms, 75), 30n * UNIT);
  assert.equal(payoutFor(terms, 135), 60n * UNIT);
  assert.equal(payoutFor(terms, 10_000), 60n * UNIT);
});

test("minutes late rounds down and ignores early arrivals", () => {
  assert.equal(minutesLate(1000, 900), 0);
  assert.equal(minutesLate(1000, 1059), 0);
  assert.equal(minutesLate(1000, 1060), 1);
});

test("consensus: two of three agree within tolerance", () => {
  const s = 1_000_000;
  assert.deepEqual(
    pickConsensus([{ kind: "Arrived", at: s + 1200 }, { kind: "Arrived", at: s + 10800 }], 2, 300),
    null
  );
  assert.deepEqual(
    pickConsensus(
      [
        { kind: "Arrived", at: s + 1200 },
        { kind: "Arrived", at: s + 10800 },
        { kind: "Arrived", at: s + 1320 },
      ],
      2,
      300
    ),
    { kind: "Landed", at: s + 1260 }
  );
  assert.deepEqual(pickConsensus([{ kind: "Cancelled" }, { kind: "Cancelled" }], 2, 300), { kind: "Cancelled" });
});

test("terms encode as a struct with sorted keys", () => {
  const back = native(termsVal(terms));
  assert.deepEqual(Object.keys(back), ["cap", "grace_mins", "premium", "rate_per_min", "sales_close", "scheduled_arrival"]);
  assert.equal(back.cap, 60n * UNIT);
});

test("simulated attestors agree, a faulty one does not", async () => {
  const meta = { id: "LF900", simulate: { delayMins: 47 } };
  const flight = { terms };
  const truth = simulatedTruth(meta, terms.scheduledArrival);
  const now = truth.at + 4 * 3600;
  const reports = [];
  for (let i = 0; i < 2; i++) reports.push(await simulatedSource(i).report(meta, flight, now));
  reports.push(await simulatedSource(2, { faulty: true }).report(meta, flight, now));
  const c = pickConsensus(reports, 2, 300);
  assert.equal(c.kind, "Landed");
  assert.equal(minutesLate(terms.scheduledArrival, c.at), 47);
});

test("nothing is reported before the plane lands", async () => {
  const meta = { id: "LF901", simulate: { delayMins: 30 } };
  const r = await simulatedSource(0).report(meta, { terms }, terms.scheduledArrival + 60);
  assert.equal(r, null);
});
