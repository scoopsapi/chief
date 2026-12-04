// Page helpers for the Danger Zone browser tests (danger-*.e2e.ts).
import type { Page } from "playwright-core";
import { expect } from "vitest";
import type { FollowScenario, PlanScenario } from "../../../src/web/mock/followScenario";
import type { Chief } from "./harness";

export const NOT_AVAILABLE = "The Danger Zone isn't available for this wallet.";

export function dangerPage(page: Page, chief: Chief) {
  const settle = async () => {
    // Loaded: something past the banner and the back link that isn't the loading skeleton.
    await page.locator("main.danger > :not(.dz-banner):not(.dz-backlink):not(.skeleton)").first().waitFor();
    await page.locator("main.danger .skeleton").waitFor({ state: "detached" });
  };
  return {
    /** The header's Danger Zone link. */
    link: () => page.locator("header.top a.dz-link"),
    /** A feature's card on the Danger Zone home. */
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
    /** The Danger Zone home on the mocks: Breakout's sample (denied: not allowlisted) and the plan's. */
    async openHome(dz: FollowScenario, plan: PlanScenario) {
      await page.goto(`${chief.url.origin}/danger?mock=1&dz=${dz}&plan=${plan}`);
      await settle();
    },
    /** Only the one line: no warning, no setup, no controls, no tables, no fields outside the sample-data banner. */
    async nothingElse() {
      const main = page.locator("main.danger");
      for (const sel of [".dz-gate", ".dz-setup", ".dz-controls", ".dz-results", ".dz-journal", ".dz-vault", ".dz-rules", ".dz-card", "table", "svg"]) expect(await main.locator(sel).count(), sel).toBe(0);
      expect(await main.locator("input, textarea, select").count()).toBe(0);
      expect(await main.locator(":scope > :not(.dz-banner):not(.dz-backlink)").count()).toBe(1);
    },
  };
}
