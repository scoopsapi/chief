// The holdings list's own words follow whose wallet it is (src/web/ui/Holdings.tsx): "You paid" and "sell it" only on
// the owner's own wallet; a read-only look or an example wallet says "This wallet paid" and offers no sale.
import { describe, expect, it } from "vitest";
import { hiddenNote, needsTag, paidLine } from "../src/web/ui/Holdings";

describe("the holdings list's words", () => {
  it("says what the owner paid as \"You paid\", unchanged", () => {
    expect(paidLine(true, 142.5, -12.34)).toBe("You paid $142.50 on average · down 12.3% since");
    expect(paidLine(true, 0.25, 40)).toBe("You paid $0.25 on average · up 40.0% since");
  });

  it("says \"This wallet paid\" on someone else's wallet, with no \"you\" in it", () => {
    const line = paidLine(false, 142.5, -12.34);
    expect(line).toBe("This wallet paid $142.50 on average · down 12.3% since");
    expect(line).not.toMatch(/\b(you|your)\b/i);
  });

  it("offers to sell a hidden token only to the owner", () => {
    expect(hiddenNote(true)).toContain("look it up or sell it");
    expect(hiddenNote(false)).toBe("If Chief got one wrong, you can still look it up. Its name stays hidden.");
    expect(hiddenNote(false)).not.toMatch(/\bsell\b/);
  });

  it("marks a holding a card is about as \"Needs you\" only on the owner's wallet", () => {
    expect(needsTag(true)).toBe("Needs you");
    expect(needsTag(false)).toBe("Needs its owner");
    expect(needsTag(false)).not.toMatch(/\b(you|your)\b/i);
  });
});
