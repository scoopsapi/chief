// A typical owner's wallet for the full-loop tests: something for each card. Empty accounts and wrapped SOL to reclaim,
// priced dust to burn, an unpriced token in a shallow pool that must never be burned (the MEANCOIN case), a valuable
// holding with a forgotten approval to revoke, and 100 JUP whose pool is draining (an exit card through Jupiter, with
// lookup tables).
import { addr, RENT, WSOL } from "../../support/wallet";
import type { AccountSpec } from "../../support/wallet";
import { USDC_MINT } from "../../../src/core/jupiter";
import { ata, JUP_MINT, jupiterAnswerFor, type World } from "./world";

export const JUP_PRICE = 0.2232;
export const JUP_HELD = 100_000_000n; // 100 JUP

export const mintOf = (label: string) => addr(`mint:${label}`);
export const poolOfMint = (label: string) => addr(`pool:${label}`);

export type Standard = {
  owner: string;
  accounts: Record<"empty1" | "empty2" | "empty3" | "empty4" | "wsol" | "dust" | "mean" | "dlg" | "jup", string>;
  mints: Record<"DUST" | "MEAN" | "DLG", string>;
  emptyLamports: number;
};

/** Puts the standard wallet for `owner` into the world, with its prices, pools, safety details and Jupiter route. */
export async function standardWallet(world: World, owner: string, o: { empties?: number; wsol?: boolean; dust?: boolean } = {}): Promise<Standard> {
  const a = (label: string) => addr(`${owner}:${label}`);
  const mints = { DUST: mintOf("DUST"), MEAN: mintOf("MEAN"), DLG: mintOf("DLG") };
  const empties = o.empties ?? 4;
  const accounts = {
    empty1: a("empty1"),
    empty2: a("empty2"),
    empty3: a("empty3"),
    empty4: a("empty4"),
    wsol: a("wsol"),
    dust: a("dust"),
    mean: a("mean"),
    dlg: a("dlg"),
    jup: await ata(owner, JUP_MINT),
  };
  const specs: AccountSpec[] = [
    ...(["empty1", "empty2", "empty3", "empty4"] as const).slice(0, empties).map((k, i) => ({ label: k, address: accounts[k], mint: addr(`mint:empty${i}`) })),
    ...(o.wsol === false ? [] : [{ label: "wsol", address: accounts.wsol, mint: WSOL, native: true, amount: 5_000_000n, decimals: 9 }]), // 0.005 SOL ≈ $0.70: a leftover, so unwrapped
    ...(o.dust === false ? [] : [{ label: "dust", address: accounts.dust, mint: mints.DUST, amount: 5_000_000_000n, decimals: 6 }]), // 5,000 DUST at $0.0001 = $0.50
    { label: "mean", address: accounts.mean, mint: mints.MEAN, amount: 2_000_000_000_000n, decimals: 6 }, // 2,000,000 MEAN, no price
    { label: "dlg", address: accounts.dlg, mint: mints.DLG, amount: 100_000_000n, decimals: 6, delegate: addr("some-old-dex"), delegatedAmount: 100_000_000n }, // 100 DLG at $0.50
    { label: "jup", address: accounts.jup, mint: JUP_MINT, amount: JUP_HELD, decimals: 6 },
  ];
  world.setWallet(owner, specs);
  world.addMarket(
    { mint: mints.DUST, symbol: "DUST", priceUsd: 0.0001, reserveUsd: 2_000, topPool: poolOfMint("DUST") },
    { mint: mints.MEAN, symbol: "MEANCOIN", priceUsd: null, reserveUsd: 300, topPool: poolOfMint("MEAN") },
    { mint: mints.DLG, symbol: "DLG", priceUsd: 0.5, reserveUsd: 900_000, topPool: poolOfMint("DLG") },
    { mint: JUP_MINT, symbol: "JUP", name: "Jupiter", priceUsd: JUP_PRICE, reserveUsd: 3_000_000, topPool: poolOfMint("JUP"), coinId: "jupiter-exchange-solana" },
  );
  world.addPool(
    { pool: poolOfMint("DUST"), reserveUsd: 2_000 },
    { pool: poolOfMint("MEAN"), reserveUsd: 300 },
    { pool: poolOfMint("DLG"), reserveUsd: 900_000 },
    { pool: poolOfMint("JUP"), reserveUsd: 3_000_000, change24hPct: -55 },
  );
  world.addInfo({ mint: JUP_MINT, mintAuthority: "yes", top10Pct: 80, gtScore: 60 }, { mint: mints.DLG, mintAuthority: "no", top10Pct: 20, gtScore: 80 });
  const { answer, tables } = await jupiterAnswerFor(owner, JUP_HELD, JUP_PRICE);
  Object.assign(world.lookupTables, tables);
  const before = world.jupiter;
  world.jupiter = (q) => (q.get("inputMint") === JUP_MINT && q.get("taker") === owner ? answer : before(q));
  return { owner, accounts, mints, emptyLamports: RENT * empties };
}

export const XSTK_PRICE = 10;
/** A scaled Token-2022 token (interest-bearing or scaled-UI, like a tokenized stock): 50 raw shown as 100. */
export const XSTK_RAW = 50_000_000n;
export const XSTK_SHOWN = 100;

/**
 * Adds a scaled Token-2022 holding to `owner`'s wallet: 50 XSTK raw (6 decimals) that the chain shows as 100, at $10 a
 * shown token ($1,000), with a deep pool. The account sits at the owner's classic associated address for the mint, the
 * address the recorded Jupiter route is moved onto; the trade's checks take the input account from the wallet itself.
 */
export async function addScaledHolding(world: World, owner: string): Promise<{ mint: string; account: string }> {
  const mint = mintOf("XSTK");
  const account = await ata(owner, mint);
  const w = world.wallets.get(owner)!;
  w.accounts.push({ label: "xstk", address: account, owner, mint, program: "token-2022", amount: XSTK_RAW, decimals: 6, uiAmount: XSTK_SHOWN });
  world.addMarket({ mint, symbol: "XSTK", priceUsd: XSTK_PRICE, reserveUsd: 5_000_000, topPool: poolOfMint("XSTK") });
  world.addPool({ pool: poolOfMint("XSTK"), reserveUsd: 5_000_000 });
  world.addInfo({ mint, mintAuthority: "no", top10Pct: 20, gtScore: 80 });
  return { mint, account };
}

/** Adds 20 real USDC and 1,000,000 of a token that only calls itself USDC (priced at $1, so it is listed). */
export async function addUsdcAndImpostor(world: World, owner: string): Promise<{ fake: string }> {
  const fake = mintOf("FAKE-USDC");
  const w = world.wallets.get(owner)!;
  w.accounts.push(
    { label: "usdc", address: await ata(owner, USDC_MINT), owner, mint: USDC_MINT, amount: 20_000_000n, decimals: 6 },
    { label: "fake-usdc", address: addr(`${owner}:fake-usdc`), owner, mint: fake, amount: 1_000_000_000_000n, decimals: 6 },
  );
  world.addMarket({ mint: USDC_MINT, symbol: "USDC", priceUsd: 1, reserveUsd: 50_000_000 }, { mint: fake, symbol: "USDC", priceUsd: 1, reserveUsd: 2_000_000, topPool: poolOfMint("FAKE-USDC") });
  world.addPool({ pool: poolOfMint("FAKE-USDC"), reserveUsd: 2_000_000 });
  return { fake };
}
