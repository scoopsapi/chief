// The page's one way to write money: dollars next to every amount, a real minus, "<$0.01", no cents from $10,000 up.
import { describe, expect, it } from "vitest";
import { money, pct, signedMoney, solUsd, tokenAmount, tokenUsd } from "../src/web/ui/format";

describe("money", () => {
  it("writes dollars with cents, and drops the cents from $10,000 up", () => {
    expect(money(2961.4)).toBe("$2,961.40");
    expect(money(0.5)).toBe("$0.50");
    expect(money(12345.67)).toBe("$12,346");
    expect(money(0)).toBe("$0.00");
  });
  it("says <$0.01 under a cent and uses a real minus", () => {
    expect(money(0.004)).toBe("<$0.01");
    expect(money(-118.2)).toBe("−$118.20");
    expect(money(null)).toBe("—");
    expect(money(Number.NaN)).toBe("—");
  });
  it("signs changes", () => {
    expect(signedMoney(6)).toBe("+$6.00");
    expect(signedMoney(-118.2)).toBe("−$118.20");
    expect(signedMoney(0)).toBe("$0.00");
  });
});

describe("pct", () => {
  it("one decimal, signed, a real minus", () => {
    expect(pct(3.84)).toBe("+3.8%");
    expect(pct(-12)).toBe("−12.0%");
    expect(pct(0.01)).toBe("0.0%");
    expect(pct(null)).toBe("—");
  });
});

describe("token amounts", () => {
  it("reads like a wallet", () => {
    expect(tokenAmount(6_200_000)).toBe("6.2M");
    expect(tokenAmount(1840.4)).toBe("1,840");
    expect(tokenAmount(21.4)).toBe("21.4");
    expect(tokenAmount(0.04123)).toBe("0.0412");
    expect(tokenAmount(0)).toBe("0");
  });
  it("puts the dollars next to the amount", () => {
    expect(tokenUsd(300, "JUP", 102.3)).toBe("300 JUP ($102.30)");
    expect(tokenUsd(300, "JUP", null)).toBe("300 JUP");
    expect(solUsd(41_000_000, 57.5)).toBe("0.041 SOL ($2.36)");
    expect(solUsd(41_000_000, null)).toBe("0.041 SOL");
  });
});
