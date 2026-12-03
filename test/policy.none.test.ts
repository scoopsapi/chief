import { describe, expect, it } from "vitest";
import { checkTransaction } from "../src/core/policy";

describe("information-only cards", () => {
  it("never allow any transaction", () => {
    expect(checkTransaction("AA==", "AJxWoTnqez1BwBgxPPN315qnfq8Fhi16NfUn6BqiBuQy", { type: "none" }).ok).toBe(false);
  });
});
