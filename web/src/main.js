import { Asset, Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import * as freighter from "@stellar/freighter-api";
import { Chain, TESTNET } from "../../lib/chain.mjs";
import { FaucetClient, LateFeeClient, TokenClient } from "../../lib/latefee.mjs";
import { fmtUsd, fromUnits, minutesLate, payoutFor, pickConsensus, toUnits } from "../../lib/codec.mjs";
import { routeFor } from "../../lib/routes.mjs";

// ---------- deployment ----------
const found = import.meta.glob("../../deployments/testnet.json", { eager: true, import: "default" });
const dep = Object.values(found)[0] ?? {};
const q = new URLSearchParams(location.search);
const LATEFEE = q.get("latefee") || dep.latefee;
const TOKEN = q.get("token") || dep.token?.contract;
const FAUCET = q.get("faucet") || dep.faucet;
const ASSET = dep.token ? new Asset(dep.token.code, dep.token.issuer) : null;

const net = { ...TESTNET, rpcUrl: dep.rpcUrl || TESTNET.rpcUrl, passphrase: dep.passphrase || TESTNET.passphrase };
const chain = new Chain(net);
const lf = LATEFEE ? new LateFeeClient(chain, LATEFEE) : null;
const token = TOKEN ? new TokenClient(chain, TOKEN) : null;
const faucet = FAUCET ? new FaucetClient(chain, FAUCET) : null;

const $ = (id) => document.getElementById(id);
const state = { flights: [], pool: null, cfg: null, reports: {}, me: null, mine: [], balance: 0n, hasTrust: false };
const nowSecs = () => Math.floor(Date.now() / 1000);

// ---------- helpers ----------
function toast(html, ms = 6000) {
  const t = $("toast");
  t.innerHTML = html;
  t.classList.remove("hidden");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add("hidden"), ms);
}
const txLink = (hash) => `<a href="${chain.txUrl(hash)}" target="_blank" rel="noreferrer">view tx</a>`;
const time = (secs) => new Date(secs * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const day = (secs) => new Date(secs * 1000).toLocaleDateString([], { month: "short", day: "numeric" });
function dur(secs) {
  secs = Math.max(0, Math.floor(secs));
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  return h ? `${h}h ${m}m` : m ? `${m}m ${String(s).padStart(2, "0")}s` : `${s}s`;
}
function termsLine(t) {
  return `${fmtUsd(t.premium)} cover · ${fmtUsd(t.ratePerMin)}/min after ${t.graceMins} min · up to ${fmtUsd(t.cap)}`;
}

const signer = {
  get publicKey() {
    return state.me;
  },
  async sign(tx) {
    if (state.burner) {
      tx.sign(state.burner);
      return tx;
    }
    const res = await freighter.signTransaction(tx.toXDR(), { networkPassphrase: net.passphrase, address: state.me });
    if (res.error) throw new Error(res.error.message || String(res.error));
    return TransactionBuilder.fromXDR(res.signedTxXdr, net.passphrase);
  },
};

async function act(label, fn) {
  try {
    toast(state.burner ? `${label}…` : `${label}… confirm in your wallet`, 60000);
    const r = await fn();
    toast(`${label}: done. ${r?.hash ? txLink(r.hash) : ""}`);
    await refresh();
    return r;
  } catch (e) {
    console.error(e);
    toast(`${label} failed: ${e.message}`, 9000);
  }
}

// ---------- flight phases ----------
function phase(f, t) {
  const s = f.status.kind;
  if (s === "Landed") return "landed";
  if (s === "Cancelled") return "cancelled";
  if (s === "Void") return "void";
  if (t < f.terms.salesClose) return "sale";
  if (t < f.terms.scheduledArrival) return "air";
  return "late";
}

/** Payout for one policy if the flight landed right now (for flights still in the air). */
function liveOwed(f, t) {
  return payoutFor(f.terms, minutesLate(f.terms.scheduledArrival, t));
}

function reportChips(f) {
  const reps = state.reports[f.id] || {};
  const entries = Object.entries(reps);
  if (!entries.length || !state.cfg) return "";
  const decided = f.status.kind === "Landed" ? f.status.at : null;
  return `<div class="reports">${entries
    .map(([who, r], i) => {
      const label =
        r.kind === "Cancelled" ? "cancelled" : `${minutesLate(f.terms.scheduledArrival, r.at)} min late`;
      let cls = "";
      if (decided != null && r.kind === "Arrived") {
        cls = Math.abs(r.at - decided) <= state.cfg.toleranceSecs ? "agree" : "out";
      } else if (f.status.kind === "Cancelled") cls = r.kind === "Cancelled" ? "agree" : "out";
      return `<span class="rep ${cls}" title="${who}">attestor ${who.slice(0, 4)}…: ${label}</span>`;
    })
    .join("")}</div>`;
}

// ---------- render ----------
function flightStatus(f, t) {
  const p = phase(f, t);
  if (p === "sale") return { cls: "sale", text: `On sale · closes in ${dur(f.terms.salesClose - t)}` };
  if (p === "air") return { cls: "air", text: `In the air · due in ${dur(f.terms.scheduledArrival - t)}` };
  if (p === "late") return { cls: "air", text: `Overdue ${dur(t - f.terms.scheduledArrival)} · meter at ${fmtUsd(liveOwed(f, t))}` };
  if (p === "landed") {
    const late = minutesLate(f.terms.scheduledArrival, f.status.at);
    return { cls: "final", text: `Landed ${late} min late · paid ${fmtUsd(payoutFor(f.terms, late))} each` };
  }
  if (p === "cancelled") return { cls: "final", text: `Cancelled · paid ${fmtUsd(f.terms.cap)} each` };
  return { cls: "void", text: "Attestors never agreed · premiums refunded" };
}

let boardKey = "";
function renderBoard() {
  const t = nowSecs();
  const board = $("board");
  if (!lf) {
    board.innerHTML = `<div class="empty">No deployment configured yet. Run <code>npm run deploy</code>.</div>`;
    return;
  }
  const flights = [...state.flights].sort((a, b) => b.terms.scheduledArrival - a.terms.scheduledArrival);
  if (!flights.length) {
    board.innerHTML = `<div class="empty">No flights listed yet.</div>`;
    return;
  }
  // Rebuild rows only when something other than the clock changed, so buttons
  // are not replaced under the pointer every second.
  const key = JSON.stringify([
    state.me,
    state.busy,
    flights.map((f) => [f.id, f.status, f.policies, phase(f, t)]),
    Object.entries(state.reports).map(([k, v]) => [k, Object.keys(v).length]),
  ]);
  if (key !== boardKey) {
    boardKey = key;
    board.innerHTML = flights
      .map((f) => {
        const r = routeFor(f.id);
        const p = phase(f, t);
        const st = flightStatus(f, t);
        const canBuy = p === "sale" && state.me && !state.busy;
        return `<div class="flight">
        <div class="code">${f.id}</div>
        <div><div class="route">${r.label}</div><div class="meta">arrives ${day(f.terms.scheduledArrival)} ${time(f.terms.scheduledArrival)}</div></div>
        <div class="meta">${termsLine(f.terms)}<br>${f.policies} policies sold</div>
        <div><div class="status ${st.cls}" data-status="${f.id}">${st.text}</div>${reportChips(f)}</div>
        <div>${p === "sale" ? `<button class="buy" data-buy="${f.id}" ${canBuy ? "" : "disabled title='Get a wallet first'"}>Buy ${fmtUsd(f.terms.premium)}</button>` : ""}</div>
      </div>`;
      })
      .join("");
  } else {
    for (const f of flights) {
      const el = board.querySelector(`[data-status="${f.id}"]`);
      if (el) el.textContent = flightStatus(f, t).text;
    }
  }
}

$("board").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-buy]");
  if (!b || b.disabled) return;
  state.busy = true;
  renderBoard();
  await act(`Buying cover on ${b.dataset.buy}`, () => lf.buy(signer, b.dataset.buy));
  state.busy = false;
  renderBoard();
});

function renderFeatured() {
  const t = nowSecs();
  const el = $("featured");
  if (!state.flights.length) {
    el.innerHTML = `<div class="sub">Flights appear here once the operator lists them.</div>`;
    return;
  }
  // Prefer a flight in the late phase, then in the air, then the latest landed one.
  const byPhase = (p) => state.flights.filter((f) => phase(f, t) === p);
  const f =
    byPhase("late")[0] ||
    byPhase("air").sort((a, b) => a.terms.scheduledArrival - b.terms.scheduledArrival)[0] ||
    byPhase("landed").sort((a, b) => b.status.at - a.status.at)[0] ||
    state.flights[0];
  const r = routeFor(f.id);
  const p = phase(f, t);
  let late = 0;
  let owed = 0n;
  let caption = "";
  if (p === "landed") {
    late = minutesLate(f.terms.scheduledArrival, f.status.at);
    owed = payoutFor(f.terms, late);
    caption = `Final. ${f.policies} traveler(s) paid automatically.`;
  } else if (p === "late") {
    late = minutesLate(f.terms.scheduledArrival, t);
    owed = liveOwed(f, t);
    caption = "Still not landed. The meter is running.";
  } else if (p === "cancelled") {
    owed = f.terms.cap;
    caption = "Cancelled. Every policy paid the cap.";
  } else {
    caption = `Due ${time(f.terms.scheduledArrival)}. The meter starts ${f.terms.graceMins} min after.`;
  }
  const pct = Number((owed * 100n) / (f.terms.cap || 1n));
  el.innerHTML = `
    <div class="route">${f.id} · ${r.label}</div>
    <div class="sub">${termsLine(f.terms)}</div>
    <div class="meter">
      <div><div class="big">${late}</div><div class="lbl">minutes late</div></div>
      <div><div class="big">${fmtUsd(owed)}</div><div class="lbl">per policy</div></div>
    </div>
    <div class="bar"><div style="width:${pct}%"></div></div>
    <div class="sub">${caption}</div>`;
}

function renderPool() {
  const p = state.pool;
  if (!p) return;
  const free = p.assets - p.reserved;
  $("pool").innerHTML = `<div class="stats">
      <div class="stat"><b>${fmtUsd(p.assets)}</b><span>in the pool</span></div>
      <div class="stat"><b>${fmtUsd(p.reserved)}</b><span>reserved for live cover</span></div>
      <div class="stat"><b>${fmtUsd(free)}</b><span>free capital</span></div>
    </div>`;
}

function renderMine() {
  if (!state.me) return;
  const el = $("mine");
  if (!state.mine.length) {
    el.innerHTML = `<div class="muted">No cover yet. Get test dollars, then pick a flight that's on sale.</div>`;
    return;
  }
  el.innerHTML = state.mine
    .sort((a, b) => b.id - a.id)
    .map((p) => {
      const f = state.flights.find((x) => x.id === p.flight);
      const r = routeFor(p.flight);
      let right = "";
      if (p.state === "Paid") right = p.amount > 0n ? `<span class="paid">+${fmtUsd(p.amount)}</span>` : `<span class="muted">on time, $0</span>`;
      else if (p.state === "Refunded") right = `<span class="paid">refunded ${fmtUsd(p.amount ?? p.terms.premium)}</span>`;
      else if (f && phase(f, nowSecs()) === "late") right = `<span class="muted">meter at ${fmtUsd(liveOwed(f, nowSecs()))}</span>`;
      else right = `<span class="muted">active</span>`;
      return `<div class="policy"><div><b>#${p.id} · ${p.flight}</b> <span class="muted">${r.label}</span></div>${right}</div>`;
    })
    .join("");
}

function renderWallet() {
  $("connect").textContent = state.me
    ? `${state.burner ? "test wallet " : ""}${state.me.slice(0, 4)}…${state.me.slice(-4)}`
    : "Connect wallet";
  $("burner").classList.toggle("hidden", !!state.me);
  $("balance").classList.toggle("hidden", !state.me);
  $("balance").textContent = `${fmtUsd(state.balance)} test dollars`;
  $("faucet").classList.toggle("hidden", !state.me || !faucet);
}

function renderAll() {
  renderFeatured();
  renderBoard();
  renderPool();
  renderMine();
  renderWallet();
}

// ---------- data ----------
async function refresh() {
  if (!lf) return renderAll();
  try {
    const [flights, pool, cfg] = await Promise.all([lf.flights(), lf.pool(), state.cfg ? state.cfg : lf.config()]);
    state.flights = flights;
    state.pool = pool;
    state.cfg = cfg;
    const t = nowSecs();
    const needReports = flights.filter((f) => t >= f.terms.salesClose).slice(0, 12);
    const reps = await Promise.all(needReports.map((f) => lf.reports(f.id).catch(() => ({}))));
    needReports.forEach((f, i) => (state.reports[f.id] = reps[i]));
    if (state.me) {
      state.mine = await lf.policiesOf(state.me).catch(() => []);
      state.balance = token ? await token.balance(state.me) : 0n;
    }
    $("updated").textContent = `updated ${new Date().toLocaleTimeString()}`;
  } catch (e) {
    console.error(e);
    $("updated").textContent = `couldn't reach testnet: ${e.message}`;
  }
  renderAll();
}

// ---------- actions ----------
$("connect").addEventListener("click", async () => {
  const c = await freighter.isConnected();
  if (!c?.isConnected) {
    toast(`Install a Stellar wallet such as <a href="https://www.freighter.app" target="_blank" rel="noreferrer">Freighter</a>, set it to Testnet, then try again.`, 10000);
    return;
  }
  const res = await freighter.requestAccess();
  if (res.error) return toast(`Wallet: ${res.error.message || res.error}`);
  state.me = res.address;
  await chain.fund(state.me).catch(() => {});
  await refresh();
});

// A throwaway testnet wallet kept in this browser, so anyone can try LateFee
// without installing anything. Testnet only.
$("burner").addEventListener("click", async () => {
  let secret = localStorage.getItem("latefee-test-wallet");
  if (!secret) {
    secret = Keypair.random().secret();
    localStorage.setItem("latefee-test-wallet", secret);
  }
  state.burner = Keypair.fromSecret(secret);
  state.me = state.burner.publicKey();
  toast("Setting up your test wallet on testnet…", 30000);
  try {
    await chain.fund(state.me);
    if (ASSET && !(await token.hasTrust(state.me))) await chain.trust(signer, ASSET);
    if (faucet && (await token.balance(state.me)) === 0n) await faucet.claim(signer);
    toast("Test wallet ready with $100 test dollars. Pick a flight that's on sale.");
  } catch (e) {
    toast(`Test wallet setup failed: ${e.message}`, 9000);
  }
  await refresh();
});

// Bring back a test wallet made earlier in this browser.
{
  const saved = localStorage.getItem("latefee-test-wallet");
  if (saved) {
    try {
      state.burner = Keypair.fromSecret(saved);
      state.me = state.burner.publicKey();
    } catch {
      localStorage.removeItem("latefee-test-wallet");
    }
  }
}

$("faucet").addEventListener("click", async () => {
  if (!ASSET) return;
  // A classic account needs a trustline before it can hold the test dollar.
  if (!(await token.hasTrust(state.me))) {
    const r = await act("Adding the test dollar to your wallet", () => chain.trust(signer, ASSET));
    if (!r) return;
  }
  await act("Claiming $100 test dollars", () => faucet.claim(signer));
});

$("deposit").addEventListener("click", () => {
  const v = Number($("lpAmount").value);
  if (!state.me || !(v > 0)) return toast("Connect a wallet and enter an amount.");
  act(`Depositing ${fmtUsd(toUnits(v))}`, () => lf.deposit(signer, toUnits(v)));
});

$("withdraw").addEventListener("click", async () => {
  if (!state.me) return toast("Connect a wallet first.");
  const shares = await lf.sharesOf(state.me);
  if (shares === 0n) return toast("You have no pool shares yet.");
  act("Withdrawing", () => lf.withdraw(signer, shares));
});

if (LATEFEE) $("contractLink").href = chain.contractUrl(LATEFEE);
else $("contractLink").classList.add("hidden");

// Keep the meter ticking every second; pull chain data every 15 seconds.
setInterval(() => {
  renderFeatured();
  renderBoard();
}, 1000);
setInterval(refresh, 15000);
refresh();

// On the hosted site, nudge the keeper so attestors report and payouts go out
// while people are watching. Anyone may trigger it; it can only do what the
// attestors' sources say.
async function pingKeeper() {
  try {
    const r = await fetch("/api/keeper", { cache: "no-store" });
    if (r.ok) {
      const body = await r.json();
      if (body.actions || body.listed) refresh();
    }
  } catch {
    /* local dev without the API: ignore */
  }
}
if (!location.hostname.match(/^(localhost|127\.)/)) {
  pingKeeper();
  setInterval(pingKeeper, 60_000);
}

// Expose for debugging in the console.
window.latefee = { chain, lf, state, fromUnits, pickConsensus };
