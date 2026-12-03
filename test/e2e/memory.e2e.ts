// Memory, end to end: rejecting a card with each reason writes a rule the owner can see; the next run applies it
// (a raised bar, a snooze or a mute, passed to Claude as a muted candidate); Forget removes it and the card returns.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Card, ChiefState, MemoryRule } from "../../src/core/types";
import { startChief, type Chief } from "./support/harness";
import { newKey } from "./support/keys";
import { standardWallet } from "./support/wallets";
import { compliantClaude, hostileClaude, JUP_MINT, walletData, World } from "./support/world";

let chief: Chief;
const world = new World();
beforeAll(async () => {
  chief = await startChief(world);
});
afterAll(() => chief?.close());

const open = (s: ChiefState, kind: Card["kind"]) => s.cards.filter((c) => c.status === "open" && c.kind === kind);

/** An owner whose reclaim card returns 3 empty accounts' rent (0.0061 SOL): above the default bar, under a raised one. */
async function owner() {
  const key = await newKey();
  await standardWallet(world, key.address, { empties: 3, wsol: false, dust: false });
  const { cookie, state } = await chief.signInAndFirstRun(key);
  expect(open(state, "reclaim")).toHaveLength(1);
  return { key, cookie, state };
}

async function reject(cookie: string, card: Card, reason: string) {
  return chief.post<{ ok: boolean; rule?: MemoryRule; error?: string }>(`/api/cards/${card.id}/reject`, { reason }, cookie);
}

/** The next (hourly) run: the new state plus what Claude was shown, if it was asked. */
async function nextRun(_cookie: string, name: string) {
  const before = world.claudeRequests.length;
  await chief.purgeCache();
  const state = await chief.tick(name);
  const req = world.claudeRequests.slice(before)[0];
  return { state, shown: req ? walletData(req) : null };
}

describe("rejecting a card teaches the agent, and the next run applies it", () => {
  it("too small (reclaim): raises the bar to 0.0075 SOL, so a 0.0061 SOL reclaim no longer makes a card; Forget brings it back", async () => {
    const { key, cookie, state } = await owner();
    const r = await reject(cookie, open(state, "reclaim")[0], "too_small");
    expect(r.body.rule).toMatchObject({ key: "bar:reclaim", kind: "reclaim", value: 0.0075, text: "Reclaim cards only when at least 0.0075 SOL", why: "you said 1 reclaim card was too small" });
    const s1 = await chief.state(key.address);
    expect(s1.memory.map((m) => m.key)).toEqual(["bar:reclaim"]);
    expect(s1.cards.find((c) => c.id === open(state, "reclaim")[0].id)?.status).toBe("rejected");

    const { state: s2, shown } = await nextRun(cookie, key.address);
    expect(open(s2, "reclaim")).toEqual([]);
    expect(s2.cards.some((c) => c.kind === "reclaim" && c.status === "rejected")).toBe(true); // history
    expect(shown?.memory.map((m) => m.id)).toEqual(["m1"]);

    expect((await chief.post("/api/memory/forget", { key: "bar:reclaim" }, cookie)).body).toEqual({ ok: true });
    expect((await chief.state(key.address)).memory).toEqual([]);
    const { state: s3 } = await nextRun(cookie, key.address);
    expect(open(s3, "reclaim")).toHaveLength(1);
  });

  it("not now (revoke): snoozes revoke cards for a day; Claude sees the candidate only as muted", async () => {
    const { key, cookie, state } = await owner();
    const r = await reject(cookie, open(state, "revoke")[0], "not_now");
    expect(r.body.rule).toMatchObject({ key: "snooze:revoke", kind: "revoke", text: "No revoke cards for a day", why: "you said not now" });
    expect(Date.parse(r.body.rule!.until!) - Date.now()).toBeGreaterThan(23 * 3600_000);
    // Claude's first answer tries to show the muted candidate anyway: refused, and sent back with the reason.
    world.claude = hostileClaude(1);
    const before = world.claudeRequests.length;
    const { state: s2, shown } = await nextRun(cookie, key.address);
    world.claude = compliantClaude();
    expect(JSON.stringify(world.claudeRequests.slice(before)[1]?.messages.at(-1))).toMatch(/c\d is muted by memory rule m1; leave it out/);
    expect(open(s2, "revoke")).toEqual([]);
    expect(shown!.candidates.map((c) => c.kind)).not.toContain("revoke");
    expect(shown!.muted).toHaveLength(1);
    expect(open(s2, "reclaim")).toHaveLength(1); // other cards are untouched
    await chief.post("/api/memory/forget", { key: "snooze:revoke" }, cookie);
    const { state: s3 } = await nextRun(cookie, key.address);
    expect(open(s3, "revoke")).toHaveLength(1);
  });

  it("holding (exit): mutes exit cards for that token for 30 days", async () => {
    const { key, cookie, state } = await owner();
    const r = await reject(cookie, open(state, "exit")[0], "holding");
    expect(r.body.rule).toMatchObject({ key: `mute:exit:${JUP_MINT}`, mint: JUP_MINT, text: "No exit cards for 30 days", why: "you are holding it long term" });
    expect(Date.parse(r.body.rule!.until!) - Date.now()).toBeGreaterThan(29 * 86400_000);
    const { state: s2 } = await nextRun(cookie, key.address);
    expect(open(s2, "exit")).toEqual([]);
    await chief.post("/api/memory/forget", { key: `mute:exit:${JUP_MINT}` }, cookie);
    const { state: s3 } = await nextRun(cookie, key.address);
    expect(open(s3, "exit")).toHaveLength(1);
  });

  it("wrong (exit) snoozes exit cards for a week; too small on a revoke (no size bar) snoozes revokes for a week", async () => {
    const { key, cookie, state } = await owner();
    const wrong = await reject(cookie, open(state, "exit")[0], "wrong");
    expect(wrong.body.rule).toMatchObject({ key: "snooze:exit", text: "No exit cards for a week", why: "you said the card was wrong" });
    const small = await reject(cookie, open(state, "revoke")[0], "too_small");
    expect(small.body.rule).toMatchObject({ key: "snooze:revoke", text: "No revoke cards for a week", why: "you said it was too small" });
    const { state: s2, shown } = await nextRun(cookie, key.address);
    expect(s2.cards.filter((c) => c.status === "open").map((c) => c.kind)).toEqual(["reclaim"]);
    expect(shown!.muted).toHaveLength(2);
    expect(s2.memory.map((m) => m.key).sort()).toEqual(["snooze:exit", "snooze:revoke"]);
  });

  it("holding (reclaim) snoozes reclaims for a week; a muted-only inbox needs no Claude call at all", async () => {
    const { key, cookie, state } = await owner();
    for (const c of [open(state, "exit")[0], open(state, "revoke")[0]]) await reject(cookie, c, "wrong");
    const r = await reject(cookie, open(state, "reclaim")[0], "holding");
    expect(r.body.rule).toMatchObject({ key: "snooze:reclaim", text: "No reclaim cards for a week", why: "you are holding those tokens" });
    const { state: s2, shown } = await nextRun(cookie, key.address);
    expect(shown).toBeNull();
    expect(s2.cards.filter((c) => c.status === "open")).toEqual([]);
    expect(s2.lastRun!.stage).toBe("done");
  });

  it("only the owner can reject or forget, only with a known reason, and only open cards", async () => {
    const { key, cookie, state } = await owner();
    const card = open(state, "reclaim")[0];
    expect((await reject("", card, "too_small")).status).toBe(401);
    expect((await reject(cookie, card, "because")).status).toBe(400);
    expect((await chief.post("/api/memory/forget", { key: "bar:reclaim" })).status).toBe(401);
    expect((await reject(cookie, card, "not_now")).body.ok).toBe(true);
    expect((await reject(cookie, card, "too_small")).body).toEqual({ ok: false });
    expect((await chief.state(key.address)).memory.map((m) => m.key)).toEqual(["snooze:reclaim"]);
  });
});
