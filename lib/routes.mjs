// Demo flights get a route picked from their id, so every app shows the same
// route without a database. Airports only; no airline is implied.
const ROUTES = [
  ["LOS", "LHR"], ["JFK", "CDG"], ["DXB", "BOM"], ["SIN", "SYD"], ["GRU", "LIS"],
  ["NRT", "LAX"], ["FRA", "JNB"], ["MEX", "MAD"], ["IST", "NBO"], ["YYZ", "AMS"],
  ["ACC", "DOH"], ["HKG", "SFO"], ["CPT", "DXB"], ["BOG", "MIA"], ["MNL", "ICN"],
];

function hash32(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function routeFor(id) {
  const [from, to] = ROUTES[hash32(String(id)) % ROUTES.length];
  return { from, to, label: `${from} → ${to}` };
}
