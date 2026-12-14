// The plans' public facts (GET /api/public/plans, src/worker/publicPlans.ts) and the beta's facts on the Danger Zone page,
// through the real Worker: open or closed as the Worker's settings say (PLAN_OPEN exactly "1", and PLAN_KEY_WRAP set),
// the cap it uses (PLAN_ACCOUNT_CAP), the seats held, nothing else; no session needed, cached for everyone, limited per
// network. In Chrome at phone size: signed out, "Set your plan" says closed, full or how to start before any sign-in,
// with the beta's facts; signed in with no plan, the same facts under the plan's own line. Screenshots of the block go
// to test-results/plans-public/ for review.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PLAN_ACCOUNT_CAP_DEFAULT, PLAN_MAX_DEPOSIT_USD, PLANS_PUBLIC_TTL_S, type PlansPublic } from "../../src/core/follow/contract";
import { PLAN_EXAMPLES } from "../../src/web/ui/danger/PlanChapter";
import { PUBLIC_RECORD_PER_NETWORK_HOUR } from "../../src/core/follow/publicRecord";
import { shardName, windowOf } from "../../src/worker/limits";
import { SAFE_CLAIM } from "./support/danger-page";
import { installFollowWorld, newChiefKey, testWrapSecret } from "./support/follow";
import { openChrome } from "./support/chrome";
import { installWallet } from "./support/fake-wallet";
import { freshIp, ROOT, startChief, type Chief } from "./support/harness";
import { newKey } from "./support/keys";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";

const SHOTS = join(ROOT, "test-results/plans-public");
const world = new World();
const chiefs: Record<"open" | "closed" | "full" | "listed" | "unwrapped", Chief> = {} as never;
const seated: string[] = [];

async function seats(chief: Chief, owners: string[], cap: number) {
  const ns = (await chief.mf.getDurableObjectNamespace("FollowDesk")) as unknown as DurableObjectNamespace;
  const stub = ns.get(ns.idFromName("plan-seats")) as unknown as { claimSeat(owner: string, cap: number): Promise<boolean> };
  for (const o of owners) expect(await stub.claimSeat(o, cap)).toBe(true);
}
const facts = (chief: Chief, ip?: string) => chief.call<PlansPublic & { error?: string }>("/api/public/plans", { headers: ip ? { "cf-connecting-ip": ip } : undefined });

beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  const ck = await newChiefKey();
  installFollowWorld(world, ck.address);
  const base = { FOLLOW_CHIEF_KEY: ck.secret, FOLLOW_FAKE_CHAIN: "1", PLAN_KEY_WRAP: testWrapSecret() };
  for (let i = 0; i < 2; i++) seated.push((await newKey()).address);
  [chiefs.open, chiefs.closed, chiefs.full, chiefs.listed, chiefs.unwrapped] = await Promise.all([
    startChief(world, { secrets: { ...base, PLAN_OPEN: "1", PLAN_ACCOUNT_CAP: "7" } }),
    startChief(world, { secrets: base }),
    startChief(world, { secrets: { ...base, PLAN_OPEN: "1", PLAN_ACCOUNT_CAP: "2" } }),
    startChief(world, { secrets: { ...base, PLAN_OPEN: seated.join(",") } }),
    startChief(world, { secrets: { FOLLOW_CHIEF_KEY: ck.secret, FOLLOW_FAKE_CHAIN: "1", PLAN_OPEN: "1" } }),
  ]);
  // Two seats held where the cap is 7 (asked before any answer is cached), and both of the 2 where it is 2.
  await seats(chiefs.open, seated, 7);
  await seats(chiefs.full, seated, 2);
});
afterAll(async () => {
  await Promise.all(Object.values(chiefs).map((c) => c?.close()));
});

describe("GET /api/public/plans", () => {
  it("answers anyone, no session, with only open, cap, taken and readAt, as each Worker's settings say", async () => {
    const want: Record<keyof typeof chiefs, Omit<PlansPublic, "readAt">> = {
      open: { open: true, cap: 7, taken: 2 },
      closed: { open: false, cap: PLAN_ACCOUNT_CAP_DEFAULT, taken: 0 },
      full: { open: true, cap: 2, taken: 2 },
      // A list of wallets opens plans to those alone: closed to the public.
      listed: { open: false, cap: PLAN_ACCOUNT_CAP_DEFAULT, taken: 0 },
      // PLAN_OPEN "1" without PLAN_KEY_WRAP: plans aren't configured, so closed.
      unwrapped: { open: false, cap: PLAN_ACCOUNT_CAP_DEFAULT, taken: 0 },
    };
    for (const [k, chief] of Object.entries(chiefs) as [keyof typeof chiefs, Chief][]) {
      const r = await facts(chief);
      expect(r.status, k).toBe(200);
      expect(Object.keys(r.body).sort(), k).toEqual(["cap", "open", "readAt", "taken"]);
      expect(r.body, k).toMatchObject(want[k]);
      expect(r.headers.get("cache-control"), k).toMatch(/^public, max-age=\d+$/);
      expect(Number(r.headers.get("cache-control")!.split("=")[1]), k).toBeLessThanOrEqual(PLANS_PUBLIC_TTL_S);
      // Nothing about who holds a seat.
      for (const o of seated) expect(JSON.stringify(r.body), k).not.toContain(o);
    }
  });

  it("is read once for everyone and reused: a seat taken meanwhile shows only after PLANS_PUBLIC_TTL_S", async () => {
    // On the listed Worker (no page test reads it): the answer cached by the test above stays, seat and all.
    const first = await facts(chiefs.listed);
    await seats(chiefs.listed, [(await newKey()).address], PLAN_ACCOUNT_CAP_DEFAULT);
    const again = await facts(chiefs.listed, freshIp());
    expect(again.body).toEqual(first.body);
    expect(again.body.taken).toBe(0);
  });

  it(`each network may ask ${PUBLIC_RECORD_PER_NETWORK_HOUR} times an hour; then refused plainly with Retry-After; another network is not`, async () => {
    const ip = freshIp();
    const net = `v4:${ip}`;
    const { start, end } = windowOf("hour");
    await chiefs.closed.useUp(shardName(net), `public-plans:${net}:${start}`, PUBLIC_RECORD_PER_NETWORK_HOUR, end, PUBLIC_RECORD_PER_NETWORK_HOUR);
    const r = await facts(chiefs.closed, ip);
    expect(r.status).toBe(429);
    expect(r.body.error).toMatch(/^Too many asks from your network this hour/);
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await facts(chiefs.closed, freshIp())).status).toBe(200);
  });
});

const chrome = await openChrome("plans-public.e2e.ts");

describe.skipIf(!chrome.available)("the beta's facts on the Danger Zone page, phone size", { timeout: 120_000 }, () => {
  let context: BrowserContext;
  let page: Page;
  const errors: string[] = [];
  beforeEach(async () => {
    ({ context, page } = await chrome.freshPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: "en-US" }));
    page.on("pageerror", (e) => errors.push(e.message));
    return async () => {
      await context.close();
    };
  });
  afterAll(() => chrome.close());

  const plan = () => page.locator("#dz-plan");
  const block = () => plan().locator(".dz-beta");
  const blockLines = async () => (await block().locator("li").allInnerTexts()).map((t) => t.trim());
  const common = [`A plan holds at most $${PLAN_MAX_DEPOSIT_USD}: everything you put in counts.`, "Chief charges no fee. You pay Solana's network fees and each swap's own costs, and you send the plan's trading key about 0.02 SOL for its fees.", "Parts of it aren't audited. You can lose what you put in."];
  async function signedOut(chief: Chief) {
    await page.goto(`${chief.url.origin}/danger/plan`);
    await page.getByText("Sign in with your wallet to use the Danger Zone.").waitFor();
    await block().waitFor();
    await expect.poll(() => plan().locator(".dz-na").count()).toBe(1);
  }
  async function signedIn(chief: Chief) {
    const key = await newKey();
    await standardWallet(world, key.address);
    await installWallet(page, [key]);
    await page.goto(chief.url.href);
    await page.getByRole("button", { name: "Connect Test Wallet" }).click();
    await page.waitForURL((u) => u.searchParams.get("w") === key.address);
    await page.goto(`${chief.url.origin}/danger/plan`);
    await block().waitFor({ timeout: 20_000 });
  }

  it("open, signed out: how to start, and the facts (7 accounts at most, 2 taken)", async () => {
    await signedOut(chiefs.open);
    expect(await plan().locator(".dz-na").innerText()).toBe("Sign in with your wallet to set a plan.");
    // What a plan is, before any sign-in: the plan page's own sample rules.
    expect(await plan().locator(".dz-examples li").allInnerTexts()).toEqual([...PLAN_EXAMPLES]);
    expect(await block().locator(".dz-beta-h").innerText()).toBe("A beta, built for a hackathon");
    expect(await blockLines()).toEqual(["Open to at most 7 plan accounts, 2 taken so far.", ...common]);
    expect(await block().innerText()).not.toMatch(SAFE_CLAIM);
    await plan().screenshot({ path: join(SHOTS, "open-signed-out.png") });
  });

  it("closed, signed out: says so instead of inviting a sign-in, with the facts", async () => {
    await signedOut(chiefs.closed);
    expect(await plan().locator(".dz-na").innerText()).toBe("New plans aren't open yet.");
    expect(await plan().getByText("Sign in with your wallet to set a plan.").count()).toBe(0);
    expect(await blockLines()).toEqual([`Open to at most ${PLAN_ACCOUNT_CAP_DEFAULT} plan accounts, none taken yet.`, ...common]);
    expect(await plan().getByRole("button").count()).toBe(0);
    await plan().screenshot({ path: join(SHOTS, "closed-signed-out.png") });
  });

  it("full, signed out: says it is full, with the facts", async () => {
    await signedOut(chiefs.full);
    expect(await plan().locator(".dz-na").innerText()).toBe("Plans are full for now, check back soon.");
    expect(await blockLines()).toEqual(["Open to at most 2 plan accounts, all taken.", ...common]);
  });

  it("open, signed in with no plan: Set up a plan, and the same facts", async () => {
    await signedIn(chiefs.open);
    await plan().getByRole("button", { name: `Set up a plan · up to $${PLAN_MAX_DEPOSIT_USD} during the beta` }).waitFor();
    expect((await blockLines()).slice(1)).toEqual(common);
    expect((await blockLines())[0]).toMatch(/^Open to at most 7 plan accounts, \d+ taken so far\.$/);
    await plan().screenshot({ path: join(SHOTS, "open-signed-in.png") });
  });

  it("closed, signed in with no plan: plans are closed, and the same facts, nothing to act on", async () => {
    await signedIn(chiefs.closed);
    await plan().getByText("Plans are closed during the beta.").waitFor();
    expect(await blockLines()).toEqual([`Open to at most ${PLAN_ACCOUNT_CAP_DEFAULT} plan accounts, none taken yet.`, ...common]);
    expect(await plan().getByRole("button").count()).toBe(0);
    await plan().screenshot({ path: join(SHOTS, "closed-signed-in.png") });
  });

  it("raised no page errors", () => {
    expect(errors).toEqual([]);
  });
});
