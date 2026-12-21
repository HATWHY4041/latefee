import { toUnits } from "../lib/codec.mjs";

export const DEFAULT_TERMS = { premium: 3, ratePerMin: 0.5, graceMins: 15, cap: 60 };

export function makeTerms(now, { salesOpenMins = 90, flightMins = 150, ...t } = {}) {
  const terms = { ...DEFAULT_TERMS, ...t };
  const salesClose = now + salesOpenMins * 60;
  return {
    salesClose,
    scheduledArrival: salesClose + flightMins * 60,
    premium: toUnits(terms.premium),
    ratePerMin: toUnits(terms.ratePerMin),
    graceMins: terms.graceMins,
    cap: toUnits(terms.cap),
  };
}

/** Keep `count` demo flights on sale, staggered so the board shows every stage. */
export async function ensureUpcomingFlights(lf, admin, now, { count = 3, log = console.log } = {}) {
  const flights = await lf.flights();
  const onSale = flights.filter((f) => f.status.kind === "Open" && f.terms.salesClose > now);
  const listed = [];
  let n = flights.length;
  for (let i = onSale.length; i < count; i++) {
    n += 1;
    const id = `LF${100 + n}`;
    const terms = makeTerms(now, { salesOpenMins: 60 + 30 * i });
    const r = await lf.listFlight(admin, id, terms);
    log(`  listed ${id}, sales close ${new Date(terms.salesClose * 1000).toISOString()}  tx ${r.hash}`);
    listed.push({ id, tx: r.hash });
  }
  return listed;
}
