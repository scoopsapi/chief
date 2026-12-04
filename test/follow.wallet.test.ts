// errorText: any wallet error in plain words, never "[object Object]" (the owner saw exactly that on an iPhone).
import { describe, expect, it } from "vitest";
import { errorText } from "../src/web/wallet";

describe("errorText", () => {
  it("keeps an Error's own message, and a string", () => {
    expect(errorText(new Error("User rejected the request."))).toBe("User rejected the request.");
    expect(errorText("  the wallet is locked ")).toBe("the wallet is locked");
  });
  it("finds the words under an Error whose message lost the wallet's object (Phantom), with its code", () => {
    const e = Object.assign(new Error(String({})), { error: { code: -32603, message: "Transaction simulation failed: AccountNotInitialized" } });
    expect(e.message).toBe("[object Object]");
    expect(errorText(e)).toBe("Transaction simulation failed: AccountNotInitialized (code -32603)");
  });
  it("reads { code, message }, nested message objects, and logs", () => {
    expect(errorText({ code: 4001, message: "User rejected the request." })).toBe("User rejected the request. (code 4001)");
    expect(errorText({ message: { error: { message: "Blockhash not found" } } })).toBe("Blockhash not found");
    expect(errorText({ data: { logs: ["Program log: x", "Program log: Error: AccountNotInitialized"] } })).toBe("Program log: x / Program log: Error: AccountNotInitialized");
    expect(errorText(Object.assign(new Error(""), { cause: new Error("network down") }))).toBe("network down");
  });
  it("falls back to the code, then JSON, never [object Object]", () => {
    expect(errorText({ code: -32002 })).toBe("the wallet refused it (code -32002) and gave no reason");
    expect(errorText({ weird: true })).toBe('{"weird":true}');
    expect(errorText({})).toBe("the wallet gave no reason");
    expect(errorText(null)).toBe("the wallet gave no reason");
    for (const e of [{}, new Error(String({})), { message: {} }, { message: String({}) }]) expect(errorText(e)).not.toContain("[object Object]");
  });
});
