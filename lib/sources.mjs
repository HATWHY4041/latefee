// Flight data sources for attestors.
//
// Each attestor runs with its own source so no single feed decides a payout.
// A source returns, for a flight, one of:
//   null                      -> nothing to report yet
//   { kind: "Cancelled" }
//   { kind: "Arrived", at }   -> unix seconds the flight landed
//
// `simulated` is what the demo uses: it derives a deterministic outcome from the
// flight id so anyone can re-run the demo and get the same result. The other
// adapters read real flight data and need their own API access.

function hash32(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** The "true" outcome of a demo flight. Same for every attestor. */
export function simulatedTruth(meta, scheduledArrival) {
  if (meta?.simulate) {
    if (meta.simulate.cancelled) return { kind: "Cancelled" };
    return { kind: "Arrived", at: scheduledArrival + Math.round(meta.simulate.delayMins * 60) };
  }
  const h = hash32(String(meta?.id ?? ""));
  if (h % 15 === 0) return { kind: "Cancelled" };
  // -10 .. +150 minutes, skewed toward small delays
  const r = (h >>> 4) % 1000;
  const delay = r < 350 ? (r % 25) - 10 : r < 800 ? 15 + (r % 60) : 75 + (r % 76);
  return { kind: "Arrived", at: scheduledArrival + delay * 60 };
}

/**
 * Simulated source for attestor number `index` (0-based). Each attestor sees the
 * landing a little differently (ADS-B, airport board, airline API all disagree by
 * a minute or so). `faulty` makes this attestor always claim the flight was on
 * time, to show that a single bad feed can't decide a payout.
 */
export function simulatedSource(index, { faulty = false } = {}) {
  const jitter = [0, 70, -50, 40, -30][index % 5];
  return {
    name: faulty ? `simulated-faulty-${index + 1}` : `simulated-${index + 1}`,
    async report(meta, flight, now) {
      const truth = simulatedTruth(meta, flight.terms.scheduledArrival);
      if (truth.kind === "Cancelled") {
        return now >= flight.terms.salesClose ? truth : null;
      }
      if (faulty) {
        // A feed that always says "on time". If the flight was late, the
        // other attestors outvote it.
        return now >= truth.at ? { kind: "Arrived", at: flight.terms.scheduledArrival } : null;
      }
      const at = truth.at + jitter;
      return now >= at ? { kind: "Arrived", at } : null;
    },
  };
}

/**
 * OpenSky Network arrivals (ADS-B). Needs meta.callsign (ICAO, e.g. "BAW117")
 * and meta.arrIcao (e.g. "KJFK"). Optional OPENSKY_TOKEN for higher limits.
 */
export function openSkySource(env = process.env) {
  return {
    name: "opensky",
    async report(meta, flight, now) {
      if (!meta?.callsign || !meta?.arrIcao) return null;
      const sched = flight.terms.scheduledArrival;
      if (now < sched - 3600) return null;
      const begin = sched - 2 * 3600;
      const end = Math.min(now, sched + 12 * 3600);
      const url = `https://opensky-network.org/api/flights/arrival?airport=${meta.arrIcao}&begin=${begin}&end=${end}`;
      const headers = env.OPENSKY_TOKEN ? { Authorization: `Bearer ${env.OPENSKY_TOKEN}` } : {};
      const res = await fetch(url, { headers });
      if (!res.ok) return null;
      const rows = await res.json();
      const hit = rows.find((r) => (r.callsign || "").trim().toUpperCase() === meta.callsign.toUpperCase());
      return hit?.lastSeen ? { kind: "Arrived", at: hit.lastSeen } : null;
    },
  };
}

/**
 * Aviationstack (airline schedules). Needs AVIATIONSTACK_KEY and meta.iata
 * (e.g. "BA117") plus meta.date (YYYY-MM-DD).
 */
export function aviationstackSource(env = process.env) {
  return {
    name: "aviationstack",
    async report(meta) {
      if (!env.AVIATIONSTACK_KEY || !meta?.iata || !meta?.date) return null;
      const url = `https://api.aviationstack.com/v1/flights?access_key=${env.AVIATIONSTACK_KEY}&flight_iata=${meta.iata}&flight_date=${meta.date}`;
      const res = await fetch(url);
      if (!res.ok) return null;
      const body = await res.json();
      const f = body?.data?.[0];
      if (!f) return null;
      if (f.flight_status === "cancelled") return { kind: "Cancelled" };
      const actual = f.arrival?.actual;
      return actual ? { kind: "Arrived", at: Math.floor(Date.parse(actual) / 1000) } : null;
    },
  };
}

export function sourceByName(name, index, env = process.env) {
  if (name === "opensky") return openSkySource(env);
  if (name === "aviationstack") return aviationstackSource(env);
  if (name === "simulated-faulty") return simulatedSource(index, { faulty: true });
  return simulatedSource(index);
}
