// Page helpers for the Danger Zone browser tests (danger-page.e2e.ts).
import type { Page } from "playwright-core";
import { expect } from "vitest";
import type { FollowScenario } from "../../../src/web/mock/followScenario";
import type { Chief } from "./harness";

export const NOT_AVAILABLE = "The Danger Zone isn't available for this wallet.";

export function dangerPage(page: Page, chief: Chief) {
  return {
    /** The header's Danger Zone link. */
    link: () => page.locator("header.top a.dz-link"),
    /** /danger on the follow mock, at one sample (extra: more of the query, e.g. "&dzfail=notsent"). */
    async open(s: FollowScenario, extra = "") {
      await page.goto(`${chief.url.origin}/danger?mock=1&dz=${s}${extra}`);
      await page.locator("main.danger").waitFor();
      await page.locator("main.danger .skeleton").waitFor({ state: "detached" });
    },
    /** Only the one line: no warning, no setup, no controls, no tables, no fields outside the sample-data banner. */
    async nothingElse() {
      const main = page.locator("main.danger");
      for (const sel of [".dz-gate", ".dz-setup", ".dz-controls", ".dz-results", ".dz-journal", ".dz-vault", "table", "svg"]) expect(await main.locator(sel).count(), sel).toBe(0);
      expect(await main.locator("input, textarea, select").count()).toBe(0);
      expect(await main.locator(":scope > :not(.dz-banner)").count()).toBe(1);
    },
  };
}
