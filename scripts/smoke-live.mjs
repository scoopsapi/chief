#!/usr/bin/env node
// Read-only check of the live site after a deploy: node scripts/smoke-live.mjs
//
// - health, the landing page, the receipt path and logout answer 200;
// - a read-only peek of the demo wallet below, then its agent's state read over the agent WebSocket;
// - fails if any open card burns a token with no price in the run's data, or if a card fact lacks call ids.
//
// It never signs, never sends a transaction and never uses a session: no cookie is sent, and the logout answer's
// cookie is ignored. The peek starts one ordinary run for that wallet (at most one every 2 minutes; when one ran
// recently the peek is refused and the existing state is checked instead).
//
// Options (environment): CHIEF_URL (default https://chief.bumpwise.trade), SMOKE_WALLET, SMOKE_SKIP_PEEK=1 (read the
// agent's state without starting a run), SMOKE_TIMEOUT_MS (default 120000 for the peek).
// Exit code 0 when every check passes, 1 otherwise.

const BASE = (process.env.CHIEF_URL || "https://chief.bumpwise.trade").replace(/\/$/, "");
const WALLET = process.env.SMOKE_WALLET || "HYe4vSaEGqQKnDrxWDrk3o5H2gznv7qtij5G6NNG8WHd";
const AGENT = `peek-${WALLET}`;
const PEEK_TIMEOUT = Number(process.env.SMOKE_TIMEOUT_MS || 120_000);

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  return ok;
};

/** A GET or POST with no cookie and no credentials. */
async function call(path, { method = "GET", body, timeout = 20_000 } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body === undefined ? { accept: "*/*" } : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "omit",
    redirect: "manual",
    signal: AbortSignal.timeout(timeout),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, text, json, type: res.headers.get("content-type") || "" };
}

/** The agent's current state, as the page receives it on connect. */
function readState(agent, timeout = 20_000) {
  const url = `${BASE.replace(/^http/, "ws")}/agents/chief-agent/${encodeURIComponent(agent)}`;
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const t = setTimeout(() => {
      ws.close();
      reject(new Error("no state over the WebSocket in time"));
    }, timeout);
    ws.addEventListener("message", (e) => {
      let f;
      try {
        f = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (f.type === "cf_agent_state" && f.state) {
        clearTimeout(t);
        ws.close();
        resolve(f.state);
      }
    });
    ws.addEventListener("error", () => {
      clearTimeout(t);
      reject(new Error("the WebSocket failed"));
    });
  });
}

const UNPRICED_BURN = /^dust tokens with no CoinGecko price burned/;
const PRICED_BURN_VALUE = /^total value of the dust burned, at CoinGecko prices/;
const NO_PRICE_RULES = new Set(["no_price", "no_market_data", "liquidity_unknown"]);

/** Problems with one open card: burns without a price in the run's data, facts without call ids. */
export function cardProblems(card, run) {
  const problems = [];
  for (const f of card.facts ?? []) {
    if (f.ours) continue;
    if (!Array.isArray(f.callIds) || f.callIds.length === 0) problems.push(`fact "${f.label}" has no call ids`);
  }
  if (card.action?.type === "close_accounts") {
    const burns = card.action.accounts.filter((a) => a.amountRaw !== "0");
    if (burns.length) {
      const unpriced = (card.facts ?? []).find((f) => UNPRICED_BURN.test(f.label) && Number(f.value) > 0);
      if (unpriced) problems.push(`burns ${unpriced.value} token(s) CoinGecko has no price for`);
      if (!(card.facts ?? []).some((f) => PRICED_BURN_VALUE.test(f.label) && (f.callIds ?? []).length > 0)) problems.push("burns tokens with no CoinGecko value in its facts");
      const blocked = new Set((run?.blocks ?? []).filter((b) => NO_PRICE_RULES.has(b.rule)).map((b) => b.mint));
      for (const b of burns) if (blocked.has(b.mint)) problems.push(`burns ${b.symbol || b.mint}, which the run found has no usable price`);
    }
  }
  return problems;
}

async function main() {
  console.log(`Smoke check of ${BASE} (read-only; no session, no signing, nothing sent)`);

  const health = await call("/api/health");
  check("GET /api/health answers 200", health.status === 200 && health.json?.ok === true && health.json?.service === "chief", `${health.status}`);

  const landing = await call("/");
  check("GET / (landing) answers 200 with the page", landing.status === 200 && landing.type.includes("text/html") && landing.text.includes('id="root"'), `${landing.status}`);

  const logout = await call("/api/auth/logout", { method: "POST" });
  check("POST /api/auth/logout answers 200", logout.status === 200 && logout.json?.ok === true, `${logout.status}`);

  if (process.env.SMOKE_SKIP_PEEK !== "1") {
    const t0 = Date.now();
    const peek = await call("/api/peek", { method: "POST", body: { address: WALLET }, timeout: PEEK_TIMEOUT });
    const ok = peek.status === 200 && peek.json?.agentName === AGENT;
    check(`POST /api/peek of ${WALLET.slice(0, 4)}…${WALLET.slice(-4)}`, ok, `${peek.status}, ${peek.json?.started ? `ran in ${Math.round((Date.now() - t0) / 1000)} s` : `not started: ${peek.json?.reason ?? peek.json?.error ?? peek.text.slice(0, 80)}`}`);
  }

  let state = null;
  try {
    state = await readState(AGENT);
    check("agent state over the WebSocket", Array.isArray(state.cards) && Array.isArray(state.timeline) && typeof state.reclaimedLamports === "number", `status ${state.status}, ${state.cards.length} cards`);
  } catch (e) {
    check("agent state over the WebSocket", false, e.message);
  }

  const run = state?.lastRun ?? null;
  if (run) {
    check("the last run finished", run.stage === "done", `${run.stage}${run.error ? `: ${run.error}` : ""}, ${run.trigger} at ${run.startedAt}`);
    const stored = await call(`/api/runs/${encodeURIComponent(AGENT)}/${encodeURIComponent(run.id)}`);
    check("GET /api/runs/{agent}/{run} answers 200", stored.status === 200 && stored.json?.id === run.id, `${stored.status}`);
    const receipt = await call(`/r/${encodeURIComponent(AGENT)}/${encodeURIComponent(run.id)}`);
    check("GET /r/{agent}/{run} (the receipt page) answers 200", receipt.status === 200 && receipt.type.includes("text/html"), `${receipt.status}`);
  } else {
    check("the agent has a run to check", false, "no lastRun in the state");
  }

  const open = (state?.cards ?? []).filter((c) => c.status === "open");
  let bad = 0;
  for (const card of open) {
    const problems = cardProblems(card, run);
    if (problems.length) {
      bad++;
      check(`open ${card.kind} card "${card.title}"`, false, problems.join("; "));
    }
  }
  check(`no open card burns an unpriced token or cites a fact without call ids (${open.length} open)`, bad === 0);

  const failed = results.filter((r) => !r.ok);
  console.log(failed.length ? `\n${failed.length} check(s) failed.` : `\nAll ${results.length} checks passed.`);
  process.exitCode = failed.length ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main()
    .catch((e) => {
      console.error(`FAIL smoke check crashed: ${e.message}`);
      process.exitCode = 1;
    })
    .finally(() => process.exit()); // don't wait for idle keep-alive connections to close
}
