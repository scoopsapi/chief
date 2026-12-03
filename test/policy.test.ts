import { describe, expect, it } from "vitest";
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  blockhash,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createNoopSigner,
  createTransactionMessage,
  generateKeyPair,
  getAddressFromPublicKey,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransaction,
  type Address,
  type Instruction,
} from "@solana/kit";
import { getSetComputeUnitLimitInstruction, getSetComputeUnitPriceInstruction } from "@solana-program/compute-budget";
import { getAddMemoInstruction } from "@solana-program/memo";
import {
  AuthorityType,
  getApproveInstruction,
  getBurnCheckedInstruction,
  getBurnInstruction,
  getCloseAccountInstruction,
  getCreateAssociatedTokenIdempotentInstruction,
  getRevokeInstruction,
  getSetAuthorityInstruction,
  getTransferCheckedInstruction,
  getTransferInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import { TOKEN_2022_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import { ALLOWED_PROGRAMS, checkTransaction, MAX_PRIORITY_FEE_LAMPORTS, WALLET_GUARD_PROGRAMS } from "../src/core/policy";
import { buildAction, receiptMemoText } from "../src/core/tx";
import { buildForUser, maxMicroLamports } from "../src/core/solana";
import type { AccountRef, CandidateAction } from "../src/core/types";
import { addr, OWNER, RENT } from "./support/wallet";

const owner = address(OWNER);
const me = createNoopSigner(owner);
const attacker = address(addr("attacker"));
const attackerSigner = createNoopSigner(attacker);
const LIGHTHOUSE = address(WALLET_GUARD_PROGRAMS[0]);

const ref = (label: string, o: Partial<AccountRef> = {}): AccountRef => ({
  account: addr(label),
  mint: addr(`${label}-mint`),
  program: "token",
  amountRaw: "0",
  decimals: 6,
  lamports: RENT,
  ...o,
});
const CLOSE: CandidateAction = {
  type: "close_accounts",
  accounts: [ref("empty-1"), ref("empty-2", { program: "token-2022" }), ref("dust", { amountRaw: "5000" })],
};
const REVOKE: CandidateAction = { type: "revoke", accounts: [ref("approved-1"), ref("approved-2", { program: "token-2022" })] };

/** Compiles instructions the way `buildForUser` does: compute limit, price, then the rest. */
function wire(ixs: Instruction[], o: { payer?: Address; units?: number | null; price?: bigint; version?: 0 | "legacy" } = {}) {
  const budget = [
    ...(o.units === null ? [] : [getSetComputeUnitLimitInstruction({ units: o.units ?? 100_000 })]),
    getSetComputeUnitPriceInstruction({ microLamports: o.price ?? 50_000n }),
  ];
  const msg = pipe(
    createTransactionMessage({ version: o.version ?? 0 }),
    (m) => setTransactionMessageFeePayer(o.payer ?? owner, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash("EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N"), lastValidBlockHeight: 1n }, m),
    (m) => appendTransactionMessageInstructions([...budget, ...ixs], m),
  );
  return getBase64EncodedWireTransaction(compileTransaction(msg));
}
const built = (action: CandidateAction) => buildAction(action, OWNER).instructions;
/** A Lighthouse assertion as Phantom appends it: an account to check and opaque assertion data. */
const lighthouse = (): Instruction => ({
  programAddress: LIGHTHOUSE,
  accounts: [{ address: owner, role: AccountRole.READONLY }],
  data: new Uint8Array([2, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9]),
});
const systemTransfer = (to: Address, lamports: bigint): Instruction => {
  const data = new Uint8Array(12);
  new DataView(data.buffer).setUint32(0, 2, true);
  new DataView(data.buffer).setBigUint64(4, lamports, true);
  return {
    programAddress: address("11111111111111111111111111111111"),
    accounts: [
      { address: owner, role: AccountRole.WRITABLE_SIGNER },
      { address: to, role: AccountRole.WRITABLE },
    ],
    data,
  };
};

const expectRefused = (r: { ok: boolean; reasons: string[] }, match?: RegExp) => {
  expect(r.ok).toBe(false);
  expect(r.reasons.length).toBeGreaterThan(0);
  for (const reason of r.reasons) expect(reason).toMatch(/^[A-Z].+\.$/); // plain sentences
  if (match) expect(r.reasons.join(" ")).toMatch(match);
};

describe("checkTransaction: what we build passes", () => {
  it("a reclaim and a revoke transaction from our builders", () => {
    expect(checkTransaction(wire(built(CLOSE)), OWNER, CLOSE)).toEqual({ ok: true, reasons: [] });
    expect(checkTransaction(wire(built(REVOKE)), OWNER, REVOKE)).toEqual({ ok: true, reasons: [] });
  });

  it("with Phantom's Lighthouse assertion and a memo added", () => {
    const ixs = [...built(CLOSE), lighthouse(), getAddMemoInstruction({ memo: "chief receipt" })];
    expect(checkTransaction(wire(ixs), OWNER, CLOSE).ok).toBe(true);
  });

  it("after the owner has signed it", async () => {
    const keys = await generateKeyPair();
    const signerAddress = await getAddressFromPublicKey(keys.publicKey);
    const action: CandidateAction = { type: "close_accounts", accounts: [ref("signed-empty")] };
    const msg = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(signerAddress, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash("EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N"), lastValidBlockHeight: 1n }, m),
      (m) => appendTransactionMessageInstructions([getSetComputeUnitLimitInstruction({ units: 20_000 }), ...buildAction(action, signerAddress).instructions], m),
    );
    const signed = await signTransaction([keys], compileTransaction(msg));
    const w = getBase64EncodedWireTransaction(signed);
    expect(checkTransaction(w, signerAddress, action)).toEqual({ ok: true, reasons: [] });
    expectRefused(checkTransaction(w, OWNER, action), /pay the fee|someone other than you/);
  });

  it("lists every allowed program from the libraries, plus Lighthouse, and not System", () => {
    expect(ALLOWED_PROGRAMS).toContain(TOKEN_PROGRAM_ADDRESS);
    expect(ALLOWED_PROGRAMS).toContain(TOKEN_2022_PROGRAM_ADDRESS);
    expect(ALLOWED_PROGRAMS).toContain("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95");
    expect(ALLOWED_PROGRAMS).not.toContain("11111111111111111111111111111111");
  });
});

describe("checkTransaction: hostile transactions are refused", () => {
  const dust = CLOSE.type === "close_accounts" ? CLOSE.accounts[2] : null!;
  const listed = address(dust.account);
  const cases: [string, () => string, RegExp][] = [
    ["an extra System transfer", () => wire([...built(CLOSE), systemTransfer(attacker, 1_000_000n)]), /System program/],
    ["a token transfer", () => wire([...built(CLOSE), getTransferInstruction({ source: listed, destination: attacker, authority: me, amount: 1n })]), /moves tokens/],
    [
      "a checked token transfer",
      () => wire([...built(CLOSE), getTransferCheckedInstruction({ source: listed, mint: address(dust.mint), destination: attacker, authority: me, amount: 1n, decimals: 6 })]),
      /moves tokens/,
    ],
    ["a close to another address", () => wire([getCloseAccountInstruction({ account: address(addr("empty-1")), destination: attacker, owner: me })]), /someone other than you/],
    [
      "a close of an unlisted account",
      () => wire([getCloseAccountInstruction({ account: address(addr("not-listed")), destination: owner, owner: me })]),
      /doesn't list/,
    ],
    [
      "a burn of an unlisted account",
      () => wire([...built(CLOSE), getBurnCheckedInstruction({ account: address(addr("valuable")), mint: address(addr("valuable-mint")), authority: me, amount: 1n, decimals: 6 })]),
      /doesn't list for burning/,
    ],
    [
      "a burn of an account listed only for closing",
      () => wire([getBurnCheckedInstruction({ account: address(addr("empty-1")), mint: address(addr("empty-1-mint")), authority: me, amount: 1n, decimals: 6 })]),
      /doesn't list for burning/,
    ],
    [
      "a larger burn than listed",
      () => wire([getBurnCheckedInstruction({ account: listed, mint: address(dust.mint), authority: me, amount: 5001n, decimals: 6 }), getCloseAccountInstruction({ account: listed, destination: owner, owner: me })]),
      /different amount/,
    ],
    [
      "a burn of the right account but another mint",
      () => wire([getBurnCheckedInstruction({ account: listed, mint: attacker, authority: me, amount: 5000n, decimals: 6 })]),
      /different token/,
    ],
    ["an unchecked burn", () => wire([getBurnInstruction({ account: listed, mint: address(dust.mint), authority: me, amount: 5000n })]), /decimals/],
    ["an approve", () => wire([...built(CLOSE), getApproveInstruction({ source: listed, delegate: attacker, owner: me, amount: 10n ** 18n })]), /right to move your tokens/],
    [
      "a setAuthority",
      () => wire([...built(CLOSE), getSetAuthorityInstruction({ owned: listed, owner: me, authorityType: AuthorityType.AccountOwner, newAuthority: attacker })]),
      /changes who controls/,
    ],
    [
      "a second signer",
      () => wire([...built(CLOSE), getCloseAccountInstruction({ account: address(addr("empty-1")), destination: owner, owner: attackerSigner })]),
      /only signer|someone other than you|someone else's authority/,
    ],
    ["someone else paying the fee", () => wire(built(CLOSE), { payer: attacker }), /pay the fee/],
    [
      "an unknown program",
      () => wire([...built(CLOSE), { programAddress: address(addr("evil-program")), accounts: [{ address: owner, role: AccountRole.WRITABLE }], data: new Uint8Array([1]) }]),
      /program we don't allow/,
    ],
    [
      "a new token account",
      () => wire([...built(CLOSE), getCreateAssociatedTokenIdempotentInstruction({ payer: me, ata: address(addr("ata")), owner: attacker, mint: address(dust.mint) })]),
      /creates a token account/,
    ],
    ["no compute limit", () => wire(built(CLOSE), { units: null }), /compute limit/],
    ["a huge priority fee", () => wire(built(CLOSE), { units: 1_400_000, price: 10_000_000n }), /priority fee/],
    ["a legacy transaction", () => wire(built(CLOSE), { version: "legacy" }), /version 0/],
    ["a close inside a revoke card", () => wire([...built(REVOKE), getCloseAccountInstruction({ account: address(addr("approved-1")), destination: owner, owner: me })]), /only revokes/],
    ["a revoke of an unlisted account", () => wire([getRevokeInstruction({ source: attacker, owner: me })]), /doesn't list/],
    ["nothing the card describes", () => wire([lighthouse()]), /does nothing/],
  ];

  for (const [name, make, match] of cases) {
    it(name, () => {
      const action = /revoke/.test(name) ? REVOKE : CLOSE;
      expectRefused(checkTransaction(make(), OWNER, action), match);
    });
  }

  it("a transaction that loads accounts from a lookup table", () => {
    const msg = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(owner, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash("EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N"), lastValidBlockHeight: 1n }, m),
      (m) => appendTransactionMessageInstructions([getSetComputeUnitLimitInstruction({ units: 50_000 }), ...built(CLOSE)], m),
    );
    const compressed = compressTransactionMessageUsingAddressLookupTables(msg, { [address(addr("lut"))]: [address(addr("empty-1"))] });
    expectRefused(checkTransaction(getBase64EncodedWireTransaction(compileTransaction(compressed)), OWNER, CLOSE), /lookup tables/);
  });

  it("garbage and swaps", () => {
    expectRefused(checkTransaction("not a transaction", OWNER, CLOSE), /could not read/);
    expectRefused(checkTransaction("AAAA", OWNER, CLOSE), /could not read/);
    expectRefused(checkTransaction(wire(built(CLOSE)), OWNER, { type: "swap_to_usdc", mint: addr("m"), amountRaw: "1", decimals: 6, maxSlippageBps: 50 }), /swap/i);
  });
});

describe("checkTransaction fuzzed with hostile instructions", () => {
  // A small seeded generator so failures reproduce.
  let seed = 20261203;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
  const listedAccounts = CLOSE.type === "close_accounts" ? CLOSE.accounts : [];

  const hostile: (() => Instruction)[] = [
    () => systemTransfer(pick([attacker, owner]), BigInt(Math.floor(rand() * 1e9))),
    () => getTransferInstruction({ source: address(pick(listedAccounts).account), destination: attacker, authority: me, amount: 1n }),
    () => getApproveInstruction({ source: address(pick(listedAccounts).account), delegate: attacker, owner: me, amount: 1n }),
    () => getSetAuthorityInstruction({ owned: address(pick(listedAccounts).account), owner: me, authorityType: pick([AuthorityType.AccountOwner, AuthorityType.CloseAccount]), newAuthority: attacker }),
    () => getCloseAccountInstruction({ account: address(pick(listedAccounts).account), destination: attacker, owner: me }),
    () => getCloseAccountInstruction({ account: address(addr(`random-${rand()}`)), destination: owner, owner: me }),
    () => {
      const r = pick(listedAccounts);
      return getBurnCheckedInstruction({ account: address(r.account), mint: address(r.mint), authority: me, amount: BigInt(r.amountRaw) + 1n + BigInt(Math.floor(rand() * 1000)), decimals: r.decimals });
    },
    () => getBurnCheckedInstruction({ account: address(addr(`random-${rand()}`)), mint: address(addr("m")), authority: me, amount: 1n, decimals: 6 }),
    () => getCloseAccountInstruction({ account: address(pick(listedAccounts).account), destination: owner, owner: attackerSigner }),
    () => getRevokeInstruction({ source: address(pick(listedAccounts).account), owner: me }),
    () => ({ programAddress: address(addr(`program-${rand()}`)), accounts: [{ address: owner, role: AccountRole.WRITABLE }], data: new Uint8Array([Math.floor(rand() * 256)]) }),
    () => {
      const r = pick(listedAccounts); // the right account under the other token program
      return getCloseAccountInstruction({ account: address(r.account), destination: owner, owner: me }, { programAddress: r.program === "token" ? TOKEN_2022_PROGRAM_ADDRESS : TOKEN_PROGRAM_ADDRESS });
    },
  ];

  it("refuses every one of 300 random mixes of our instructions, Lighthouse and 1 to 3 hostile ones", () => {
    let refused = 0;
    for (let i = 0; i < 300; i++) {
      const ixs: Instruction[] = [...built(CLOSE)];
      if (rand() < 0.5) ixs.push(lighthouse());
      const n = 1 + Math.floor(rand() * 3);
      for (let k = 0; k < n; k++) ixs.splice(Math.floor(rand() * (ixs.length + 1)), 0, pick(hostile)());
      let w: string;
      try {
        w = wire(ixs);
      } catch {
        continue; // too large to compile: never reaches a wallet anyway
      }
      const r = checkTransaction(w, OWNER, CLOSE);
      expect(r.ok, `mix ${i} passed`).toBe(false);
      expect(r.reasons.length).toBeGreaterThan(0);
      refused++;
    }
    expect(refused).toBeGreaterThan(250);
  });
});

describe("checkTransaction: wallet guard and memo limits", () => {
  const guard = (data: number[], accounts: Address[] = [owner]): Instruction => ({
    programAddress: LIGHTHOUSE,
    accounts: accounts.map((a) => ({ address: a, role: AccountRole.READONLY })),
    data: new Uint8Array(data),
  });
  const receipt = () => getAddMemoInstruction({ memo: receiptMemoText("run-2026-12-03T06-00", "ab".repeat(32)) });

  it("accepts up to three assertions and one receipt memo", () => {
    expect(checkTransaction(wire([...built(CLOSE), guard([2, 1]), guard([5]), guard([9, 0, 0]), receipt()]), OWNER, CLOSE)).toEqual({ ok: true, reasons: [] });
  });

  it("refuses guard instructions that write or close memory, or carry no data", () => {
    expectRefused(checkTransaction(wire([...built(CLOSE), guard([0, 0, 0])]), OWNER, CLOSE), /writes or closes/);
    expectRefused(checkTransaction(wire([...built(CLOSE), guard([1])]), OWNER, CLOSE), /writes or closes/);
    expectRefused(checkTransaction(wire([...built(CLOSE), guard([])]), OWNER, CLOSE), /writes or closes/);
  });

  it("refuses guard instructions that name the System or a token program", () => {
    for (const p of [address("11111111111111111111111111111111"), TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS, address(ALLOWED_PROGRAMS[2])]) {
      expectRefused(checkTransaction(wire([...built(CLOSE), guard([2], [owner, p])]), OWNER, CLOSE), /names the System or a token program/);
    }
  });

  it("allows a guard check per account the card touches, refuses one more, and refuses a second memo", async () => {
    const { guardLimit } = await import("../src/core/policy");
    const n = CLOSE.type === "close_accounts" ? CLOSE.accounts.length : 0;
    const limit = guardLimit(n);
    expect(limit).toBe(3 + n);
    const guards = (k: number) => Array.from({ length: k }, () => guard([2]));
    expect(checkTransaction(wire([...built(CLOSE), ...guards(limit)]), OWNER, CLOSE)).toEqual({ ok: true, reasons: [] }); // Phantom checking each account
    expectRefused(checkTransaction(wire([...built(CLOSE), ...guards(limit + 1)]), OWNER, CLOSE), new RegExp(`more than ${limit} wallet guard`));
    expect(guardLimit(500)).toBe(32);
    expectRefused(checkTransaction(wire([...built(CLOSE), receipt(), getAddMemoInstruction({ memo: "second" })]), OWNER, CLOSE), /more than one memo/);
  });
});

describe("buildForUser keeps our own fee under the policy's ceiling", () => {
  it("clamps an outsized priority fee estimate", async () => {
    const units = buildAction(CLOSE, OWNER).computeUnits;
    const rpc = { getLatestBlockhash: () => ({ send: async () => ({ value: { blockhash: blockhash("EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N"), lastValidBlockHeight: 9n } }) }) };
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ result: { priorityFeeEstimate: 50_000_000_000 } }))) as typeof fetch;
    try {
      const out = await buildForUser(rpc as never, "https://example.invalid", owner, built(CLOSE), units);
      expect(out.microLamports).toBe(maxMicroLamports(units));
      expect((BigInt(out.microLamports) * BigInt(units)) / 1_000_000n).toBeLessThanOrEqual(MAX_PRIORITY_FEE_LAMPORTS);
      expect(checkTransaction(out.wire, OWNER, CLOSE)).toEqual({ ok: true, reasons: [] });
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
