// The holdings list's own words follow whose wallet it is (src/web/ui/Holdings.tsx): "You paid" and "sell it" only on
// the owner's own wallet; a read-only look or an example wallet says "This wallet paid" and offers no sale.
import { describe, expect, it } from "vitest";
import { buyPrice, hiddenNote, needsTag, paidLine } from "../src/web/ui/Holdings";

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

  it("writes a tiny buy price with its significant digits, never \"<$0.01\" (Dec 12, live: \"paid <$0.01 on average · up 107.7% since\")", () => {
    expect(paidLine(false, 0.0025348942914132588, 107.7)).toBe("This wallet paid $0.0025 on average · up 107.7% since");
    expect(paidLine(true, 0.00001234, -40)).toBe("You paid $0.000012 on average · down 40.0% since");
    expect(buyPrice(0.009996)).toBe("$0.01");
    expect(buyPrice(0.01)).toBe("$0.01");
    expect(buyPrice(142.5)).toBe("$142.50");
    for (const p of [0.0025, 0.00001234, 0.000001]) expect(buyPrice(p)).not.toMatch(/[<e]/);
  });
  it("leaves the line out when the price is too small to read", () => {
    expect(buyPrice(0.0000009)).toBeNull();
    expect(paidLine(false, 0.0000009, 12)).toBeNull();
    expect(buyPrice(0)).toBeNull();
  });
});
