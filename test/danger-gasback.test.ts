// The plan page's gas_back call (src/web/api.ts livePlanActions().gasBack), against every kind of answer the plan desk
// gives (src/core/follow/desk.ts gasBack): a refusal before sending is "not sent" (it throws with notSent), only a lost
// answer, an unconfirmed send or a server error that doesn't say it stopped before sending is "may have been sent".
import { afterEach, describe, expect, it, vi } from "vitest";
import { livePlanActions } from "../src/web/api";
import type { FollowFail } from "../src/web/live/types";

const actions = livePlanActions(async () => {
  throw new Error("gas_back never asks the wallet");
}, "Owner1111111111111111111111111111111111111");

function answer(status: number, body: unknown) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })));
}
afterEach(() => vi.unstubAllGlobals());

async function refusal(): Promise<FollowFail> {
  try {
    await actions.gasBack();
  } catch (e) {
    return e as FollowFail;
  }
  throw new Error("expected a refusal");
}

describe("gas_back answers", () => {
  it("landed: done, with what was sent", async () => {
    answer(200, { ok: true, signature: "sig1", confirmed: true, lamports: "14195000" });
    expect(await actions.gasBack()).toEqual({ signatures: ["sig1"], lamports: "14195000" });
  });

  it("sent but not confirmed (202): pending; landed but failed: failed; neither is done", async () => {
    answer(202, { ok: false, signature: "sig2", confirmed: false, lamports: "1" });
    expect(await actions.gasBack()).toMatchObject({ signatures: ["sig2"], pending: true });
    answer(200, { ok: false, signature: "sig3", confirmed: true, lamports: "1" });
    expect(await actions.gasBack()).toMatchObject({ signatures: ["sig3"], failed: true });
  });

  it("refused before sending: not sent, whatever the status (Solana's refusal, the desk's checks, no blockhash)", async () => {
    for (const [status, body] of [
      [422, { error: "Solana refused it before sending (blockhash not found)", notSent: true }],
      [500, { error: "refused to sign: not one System transfer" }],
      [503, { error: "Solana can't be reached here right now" }],
      [503, { error: "the trading key's SOL could not be read; try again" }],
      [502, { error: "could not get a recent blockhash" }],
      [400, { error: "the trading key has no SOL to send back" }],
      [409, { error: "this plan has no trading key" }],
    ] as const) {
      answer(status, body);
      const e = await refusal();
      expect(e.notSent, `${status} ${body.error}`).toBe(true);
      expect(e.message).toBe(body.error);
    }
  });

  it("no answer, or a server error that doesn't say it stopped before sending: it may have been sent", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    expect(await actions.gasBack()).toEqual({ signatures: [], unknown: true });
    answer(502, { error: "an outside service did not answer; try again shortly" });
    expect(await actions.gasBack()).toEqual({ signatures: [], unknown: true });
  });
});
