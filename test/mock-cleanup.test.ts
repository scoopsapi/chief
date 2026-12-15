// Sample data (?mock=1): the "Get SOL back" cleanup credits only the accounts that were picked, the same figure the
// picker showed before the click, and no simulated signing hands back a block-explorer link for a made-up signature.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockActions, mockStateOf } from "../src/web/mock/store";
import { MOCK_DEMO_WALLET, MOCK_SAMPLE_ADDRESS } from "../src/web/config";

const RENT = 2_039_280; // lamports in one sample token account
const explorer = /solscan\.io|explorer\.solana|solana\.fm|https?:/i;

async function settle<T>(p: Promise<T>): Promise<T> {
  await vi.runAllTimersAsync();
  return p;
}

describe("sample cleanup (mock mode)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("the reviewer's case: 15 empty accounts picked, the 5 dust burns left unticked, credits 15 accounts, not 20", async () => {
    const wallet = MOCK_DEMO_WALLET;
    const card = mockStateOf(wallet).cards.find((c) => c.kind === "reclaim")!;
    expect(card.action.type).toBe("close_accounts");
    const accounts = card.action.type === "close_accounts" ? card.action.accounts : [];
    expect(accounts).toHaveLength(20);
    // What the picker ticks by default: everything but the burns (the same rule as ReclaimPicker).
    const picked = accounts.filter((a) => a.amountRaw === "0");
    expect(picked).toHaveLength(15);
    const preview = picked.reduce((n, a) => n + a.lamports, 0);
    expect((preview / 1e9).toFixed(4)).toBe("0.0306");
    const before = mockStateOf(wallet).reclaimedLamports;

    const r = await settle(mockActions(wallet).signCard(card.id, () => {}, picked.map((a) => a.account)));

    expect(r.lamports).toBe(preview); // what the receipt shows
    expect(mockStateOf(wallet).reclaimedLamports - before).toBe(preview); // the "SOL back" counter
    expect(r.solscan).not.toMatch(explorer);
    const signed = mockStateOf(wallet).cards.find((c) => c.id === card.id);
    expect(signed?.status).toBe("signed");
    expect(signed?.simulation?.solChangeLamports).toBe(preview); // what the signed card shows when drawn again
  });

  it("picking a few accounts credits exactly those", async () => {
    const wallet = MOCK_SAMPLE_ADDRESS.dusty;
    const card = mockStateOf(wallet).cards.find((c) => c.kind === "reclaim")!;
    const accounts = card.action.type === "close_accounts" ? card.action.accounts : [];
    const three = accounts.slice(0, 3).map((a) => a.account);
    const r = await settle(mockActions(wallet).signCard(card.id, () => {}, three));
    expect(r.lamports).toBe(3 * RENT);
    expect(mockStateOf(wallet).reclaimedLamports).toBe(3 * RENT);
  });

  it("no simulated trade or card signature links to a block explorer", async () => {
    const wallet = MOCK_DEMO_WALLET;
    const actions = mockActions(wallet);
    const revoke = mockStateOf(wallet).cards.find((c) => c.kind === "revoke")!;
    const card = await settle(actions.signCard(revoke.id, () => {}));
    expect(card.solscan).not.toMatch(explorer);
    const q = await settle(actions.quoteTrade({ mint: "So11111111111111111111111111111111111111112", side: "sell", quote: "USDC", amountRaw: "1000000" }));
    const trade = await settle(actions.signTrade(q, () => {}));
    expect(trade.solscan).not.toMatch(explorer);
  });
});
