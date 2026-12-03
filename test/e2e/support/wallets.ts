// A typical owner's wallet for the full-loop tests: something for each card. Empty accounts and wrapped SOL to reclaim,
// priced dust to burn, an unpriced token in a shallow pool that must never be burned (the MEANCOIN case), a valuable
// holding with a forgotten approval to revoke, and 100 JUP whose pool is draining (an exit card through Jupiter, with
// lookup tables).
import { addr, RENT, WSOL } from "../../support/wallet";
import type { AccountSpec } from "../../support/wallet";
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
