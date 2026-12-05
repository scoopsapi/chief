// Page helpers for the Danger Zone browser tests (danger-*.e2e.ts). The Danger Zone is one page (/danger) with a
// Breakout chapter (#dz-breakout) and a plan chapter (#dz-plan); every control opens in a sheet ([data-sheet=…]).
import type { Page } from "playwright-core";
import { expect } from "vitest";
import type { FollowScenario, PlanScenario } from "../../../src/web/mock/followScenario";
import type { Chief } from "./harness";

/** Any wording that tells the owner money can't leave the account: never true while a stolen key can trade it away. */
export const SAFE_CLAIM = /(can'?t|cannot|can never|never|unable to|no way to|won'?t)\s+(\w+\s+){0,2}(take|move|send|get|withdraw|drain|steal|lose)\b|take (your |the )?money out|money (is |stays )?safe|nothing can leave/i;

/** What anyone who isn't invited sees in place of following: Breakout's public record, following locked. */
export const INVITE_ONLY = "Following is invite-only for now";

export function dangerPage(page: Page, chief: Chief) {
  const settle = async () => {
    // Loaded: the page's band is up and no chapter is still loading.
    await page.locator("main.danger .dz-band").waitFor();
    await expect.poll(() => page.locator("main.danger .skeleton").count(), { timeout: 15_000 }).toBe(0);
  };
  const chapter = (f: "breakout" | "plan") => page.locator(`#dz-${f}`);
  const sheet = (hash: string) => page.locator(`[data-sheet="${hash}"]`);
  return {
    settle,
    chapter,
    sheet,
    /** The header's Danger Zone link. */
    link: () => page.locator("header.top a.dz-link"),
    /** A feature's tile at the top of the Danger Zone. */
    card: (title: "Follow Breakout" | "Set your plan") => page.locator("a.dz-card", { has: page.locator(".dz-card-title", { hasText: title }) }),
    /** /danger/breakout on the follow mock, at one sample (extra: more of the query, e.g. "&dzfail=notsent"). */
    async open(s: FollowScenario, extra = "") {
      await page.goto(`${chief.url.origin}/danger/breakout?mock=1&dz=${s}${extra}`);
      await settle();
    },
    /** /danger/plan on the plan mock, at one sample. */
    async openPlan(s: PlanScenario, extra = "") {
      await page.goto(`${chief.url.origin}/danger/plan?mock=1&plan=${s}${extra}`);
      await settle();
    },
    /** The Danger Zone on the mocks: Breakout's sample (denied: not allowlisted) and the plan's. */
    async openHome(dz: FollowScenario, plan: PlanScenario) {
      await page.goto(`${chief.url.origin}/danger?mock=1&dz=${dz}&plan=${plan}`);
      await settle();
    },
    /** The setup sheet, from the chapter's button (the warning first until it is accepted). */
    async startSetup(f: "breakout" | "plan") {
      await chapter(f)
        .getByRole("button", { name: f === "breakout" ? /^(Follow Breakout|Carry on setting up)$/ : /^(Set up a plan|Carry on setting up)/ })
        .click();
      await sheet(`setup-${f}`).waitFor();
    },
    /** The account's Manage sheet (with "Add money" open at once when asked). */
    async manage(f: "breakout" | "plan", addMoney = false) {
      await chapter(f)
        .getByRole("button", { name: addMoney ? (f === "breakout" ? "Add money to Breakout" : "Add money to your plan") : "Manage", exact: true })
        .click();
      await sheet(`manage-${f}`).waitFor();
    },
    /** Opens the Manage sheet's Emergency fold (stop all trading, remove the key). */
    async emergency() {
      const fold = page.locator(".dz-emergency");
      if (!(await fold.evaluate((d) => (d as HTMLDetailsElement).open))) await fold.locator("summary").click();
    },
    /** Closes whatever sheet is open (its × button). */
    async closeSheet() {
      await page.locator(".sheet .sheet-x").click();
      await expect.poll(() => page.locator(".sheet").count()).toBe(0);
    },
    /** The rule sheet, from "Add a rule" in the plan chapter. */
    async addRule() {
      await chapter("plan").getByRole("button", { name: "Add a rule" }).click();
      await sheet("rule").waitFor();
    },
    /** Opens a fold in a chapter by its summary ("All activity", "Trade by trade", "Account details"). */
    async fold(f: "breakout" | "plan", summary: string) {
      const d = chapter(f).locator("details", { has: page.locator(`summary:has-text("${summary}")`) }).first();
      if (!(await d.evaluate((x) => (x as HTMLDetailsElement).open))) await d.locator("summary").first().click();
      await d.locator(".fold-in").first().waitFor(); // a fold's content renders once it is open
    },
    /** Breakout for anyone not invited: its public record and following locked; no warning, setup, controls or form. */
    async publicOnly() {
      const b = chapter("breakout");
      await b.getByRole("button", { name: INVITE_ONLY }).waitFor();
      expect(await b.getByRole("button", { name: INVITE_ONLY }).isDisabled()).toBe(true);
      for (const sel of [".dz-gate", ".dz-setup", ".dz-controls", ".dz-results", ".dz-journal", ".dz-vault", ".dz-rules", ".dz-value", ".dz-open"]) expect(await b.locator(sel).count(), sel).toBe(0);
      expect(await b.locator("input, textarea, select").count()).toBe(0);
      expect(await page.locator(".sheet").count()).toBe(0);
    },
  };
}
