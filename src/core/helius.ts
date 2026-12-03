// Helius reader: the wallet's token accounts straight from Solana, including empty and dead ones that CoinGecko's
// balances list leaves out (it only lists holdings by value). Standard RPC methods, about 1 credit each.
import { CallLog, fetchJson, type JsonCache, noCache } from "./calls";

export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

export type TokenAccount = {
  account: string; // the token account's own address
  mint: string;
  program: "token" | "token-2022";
  owner: string;
  amountRaw: bigint;
  decimals: number;
  uiAmount: number;
  lamports: number; // rent held, returned in full when the account is closed
  state: "initialized" | "frozen" | "uninitialized" | string;
  isNative: boolean; // wrapped SOL
  delegate: string | null;
  delegatedAmountRaw: bigint;
  closeAuthority: string | null;
  extensions: string[]; // Token-2022 extension names, e.g. "transferFeeAmount", "confidentialTransferAccount"
  withheldFeeRaw: bigint; // Token-2022 transfer fees withheld in the account (blocks closing until harvested)
};

type RpcAccount = {
  pubkey: string;
  account: {
    lamports: number;
    data: { program: string; parsed: { type: string; info: Record<string, unknown> } };
  };
};

export function parseTokenAccounts(value: RpcAccount[], program: "token" | "token-2022"): TokenAccount[] {
  return value
    .filter((v) => v.account?.data?.parsed?.type === "account")
    .map((v) => {
      const info = v.account.data.parsed.info;
      const ta = (info.tokenAmount ?? {}) as { amount?: string; decimals?: number; uiAmount?: number | null };
      const delegated = (info.delegatedAmount ?? {}) as { amount?: string };
      const exts = ((info.extensions as { extension: string; state?: Record<string, unknown> }[] | undefined) ?? []);
      const feeExt = exts.find((e) => e.extension === "transferFeeAmount");
      return {
        account: v.pubkey,
        mint: String(info.mint),
        program,
        owner: String(info.owner),
        amountRaw: BigInt(ta.amount ?? "0"),
        decimals: Number(ta.decimals ?? 0),
        uiAmount: Number(ta.uiAmount ?? 0),
        lamports: v.account.lamports,
        state: String(info.state ?? "initialized"),
        isNative: Boolean(info.isNative),
        delegate: (info.delegate as string | undefined) ?? null,
        delegatedAmountRaw: BigInt(delegated.amount ?? "0"),
        closeAuthority: (info.closeAuthority as string | undefined) ?? null,
        extensions: exts.map((e) => e.extension),
        withheldFeeRaw: BigInt(String((feeExt?.state as { withheldAmount?: unknown } | undefined)?.withheldAmount ?? "0")),
      };
    });
}

export class Helius {
  constructor(
    private readonly key: string,
    private readonly log: CallLog,
    private readonly cache: JsonCache = noCache,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private rpcUrl() {
    return `https://mainnet.helius-rpc.com/?api-key=${this.key}`;
  }

  private async rpc<T>(label: string, method: string, params: unknown[]) {
    const r = await fetchJson<{ result?: T; error?: { message?: string } }>(
      this.log,
      this.cache,
      {
        source: "helius",
        label,
        path: method,
        url: this.rpcUrl(),
        init: { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) },
        timeoutMs: 15_000,
      },
      this.fetchImpl,
    );
    if (r.data.error || r.data.result === undefined) {
      r.call.status = "error";
      r.call.note = r.data.error?.message?.slice(0, 160) ?? "no result";
      throw new Error(`${label}: ${r.call.note}`);
    }
    return { result: r.data.result, call: r.call };
  }

  /** Every token account the wallet owns, under both token programs. */
  async tokenAccounts(owner: string) {
    const [classic, t22] = await Promise.all(
      [
        [TOKEN_PROGRAM, "token"],
        [TOKEN_2022_PROGRAM, "token-2022"],
      ].map(([programId, kind]) =>
        this.rpc<{ value: RpcAccount[] }>(
          kind === "token" ? "your token accounts" : "your Token-2022 accounts",
          "getTokenAccountsByOwner",
          [owner, { programId }, { encoding: "jsonParsed", commitment: "confirmed" }],
        ).then((r) => ({ accounts: parseTokenAccounts(r.result.value, kind as "token" | "token-2022"), call: r.call })),
      ),
    );
    return { accounts: [...classic.accounts, ...t22.accounts], calls: [classic.call, t22.call] };
  }

  async solBalance(owner: string) {
    const r = await this.rpc<{ value: number }>("your SOL balance", "getBalance", [owner, { commitment: "confirmed" }]);
    return { lamports: r.result.value, call: r.call };
  }
}
