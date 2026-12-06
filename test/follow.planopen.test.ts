// PLAN_OPEN, per wallet: "1" opens plans to every signed-in wallet; a comma-separated list of addresses only to those;
// unset or anything else to nobody. Malformed entries are ignored and never open plans to all.
import { describe, expect, it } from "vitest";
import { planOpenFor, planOpenToAll } from "../src/core/follow/planOpen";

const A = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const B = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const C = "DRpbCBMxVnDK7maPM5tGv6MvB3v1sRMC86PZ8okm21hy";

describe("PLAN_OPEN", () => {
  it("unset, empty or anything but \"1\" or addresses: closed to everyone", () => {
    for (const v of [undefined, "", " ", "0", "true", "yes", "*", "all", "open", "11", "1,", ",1", "1 1"]) {
      for (const w of [A, B]) expect(planOpenFor(v, w), JSON.stringify(v)).toBe(false);
    }
  });
  it("\"1\" (spaces around it allowed): open to every wallet", () => {
    for (const v of ["1", " 1", "1 ", "\t1\n"]) for (const w of [A, B, C]) expect(planOpenFor(v, w)).toBe(true);
  });
  it("a list: open only to the listed wallets, spaces around entries allowed", () => {
    const v = ` ${A} ,${B}`;
    expect(planOpenFor(v, A)).toBe(true);
    expect(planOpenFor(v, B)).toBe(true);
    expect(planOpenFor(v, C)).toBe(false);
    expect(planOpenFor(A, A)).toBe(true); // a list of one
    expect(planOpenFor(A, B)).toBe(false);
  });
  it("bad entries are ignored, never read as open to all; a \"1\" inside a list is just a bad entry", () => {
    const v = `1, *, not-an-address, ${A}x, ,${A.slice(0, 20)}, ${B}`;
    expect(planOpenFor(v, B)).toBe(true);
    expect(planOpenFor(v, A)).toBe(false);
    expect(planOpenFor(v, C)).toBe(false);
    expect(planOpenFor("1,*", C)).toBe(false);
    // Matching is exact: no case folding, no partial matches.
    expect(planOpenFor(A.toLowerCase(), A)).toBe(false);
    expect(planOpenFor(`${A}`, A.slice(0, 40))).toBe(false);
  });
});

describe("PLAN_OPEN, as the public facts say it before a sign-in (GET /api/public/plans)", () => {
  it("open to the public only when it is exactly \"1\" (spaces around it allowed): a list of wallets reads as closed", () => {
    for (const v of ["1", " 1 ", "1\n"]) expect(planOpenToAll(v), JSON.stringify(v)).toBe(true);
    for (const v of [undefined, "", "0", "true", "all", "11", "1,", `${A}`, `${A},${B}`, `1,${A}`]) expect(planOpenToAll(v), JSON.stringify(v)).toBe(false);
  });
  it("never says open when no wallet at all could start a plan", () => {
    for (const v of [undefined, "", "0", "true", "all", "11", "1,"]) {
      expect(planOpenToAll(v)).toBe(false);
      expect(planOpenFor(v, C)).toBe(false);
    }
  });
});
