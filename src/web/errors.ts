// Wallet and Solana refusals in plain words. A program's error code means something only for the program that raised
// it, so a reason is given only for a known program and code; otherwise the words say the transaction was refused, and
// the short code goes in a Details line (`code`). Never a guessed reason. Pure, so the Danger Zone can use it too.

export const PROGRAMS = {
  token: ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"],
  system: ["11111111111111111111111111111111"],
  jupiter: ["JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"],
} as const;

const is = (program: string | null, kind: keyof typeof PROGRAMS) => program !== null && (PROGRAMS[kind] as readonly string[]).includes(program);

/** What a known program's error code means, or null when Chief can't be sure. */
export function programErrorText(program: string | null, code: number): string | null {
  if (is(program, "token") && code === 1) return "Your account didn't hold enough of that token for this.";
  if (is(program, "system") && code === 1) return "There isn't enough SOL in your wallet to pay for this. Add a little SOL and try again.";
  if (is(program, "jupiter") && code === 6001) return "The price moved too much while you were signing, so the trade stopped itself. Try again.";
  return null;
}

/** "JUP6…TaV4 0x1771": a program error's short code, for a Details line. */
export const shortCode = (program: string | null, code: number) => `${program ? `${program.slice(0, 4)}…${program.slice(-4)} ` : ""}0x${code.toString(16)}`;

export type PlainError = { text: string; code: string | null };

/** The person's words for a refusal, and the short code behind it when there is one. */
export function plainErrorParts(raw: string): PlainError {
  const e = raw.trim();
  const say = (text: string, code: string | null = null): PlainError => ({ text, code });
  if (/user rejected|rejected the request|user declined|declined|cancel(l)?ed|denied/i.test(e)) return say("You cancelled it in your wallet.");
  if (/wallet changed the transaction/i.test(e)) {
    const detail = e.match(/\(([^)]*)\)/)?.[1];
    return say(`Your wallet changed part of the transaction after Chief built it, so Chief didn't send it${detail ? ` (${detail})` : ""}.`);
  }
  if (/final safety check/i.test(e)) return say(`Chief's last safety check refused the signed transaction: ${e.replace(/^our final safety check stopped it: /i, "")}`);
  if (/build this card again|blockhash not found|block height exceeded|transaction expired|has expired/i.test(e)) return say("That took too long and the transaction expired. Try again and sign within a minute.");
  // A program's own error: its meaning depends on the program ("Program <id> failed: custom program error: 0x1").
  const withProgram = e.match(/Program ([1-9A-HJ-NP-Za-km-z]{32,44}) failed: custom program error: (0x[0-9a-f]+)/i);
  const bare = withProgram ? null : e.match(/custom program error: (0x[0-9a-f]+)/i);
  if (withProgram || bare) {
    const program = withProgram ? withProgram[1]! : null;
    const code = parseInt((withProgram ? withProgram[2] : bare![1])!, 16);
    return say(programErrorText(program, code) ?? "The transaction was refused on Solana, so nothing changed.", shortCode(program, code));
  }
  if (/insufficient lamports|attempt to debit an account but found no record/i.test(e)) return say("There isn't enough SOL in your wallet to pay for this. Add a little SOL and try again.");
  if (/simulation failed|program error/i.test(e)) return say("Solana's test run of the transaction failed, so it wasn't sent. Try again in a moment.");
  if (/failed to fetch|networkerror|network error|load failed/i.test(e)) return say("Your connection dropped before Chief answered. Check your connection and try again.");
  if (/^HTTP 429\b|too many requests/i.test(e)) return say("Too many requests right now. Try again in a minute.");
  if (/^HTTP 40[13]\b/i.test(e)) return say("Chief can't do that for this wallet. Sign in as its owner first.");
  if (/^HTTP 404\b/i.test(e)) return say("Chief couldn't find that any more. Refresh the page.");
  if (/^HTTP 5\d\d\b|bad gateway|service unavailable/i.test(e)) return say("Chief's server didn't answer. Try again in a minute.");
  if (/gave no reason|\[object Object\]|the wallet refused it \(code/i.test(e)) return say("Your wallet stopped it without saying why.");
  return say(e);
}

export const plainError = (raw: string) => plainErrorParts(raw).text;

/**
 * A transaction that reached Solana but failed (its meta.err, as getTransaction gives it), in plain words: the
 * failing instruction's program is named by the server (`program`), so the code is read for that program only.
 */
export function failedTxText(err: unknown, program: string | null): PlainError {
  const ix = (err as { InstructionError?: [number, unknown] } | null)?.InstructionError;
  const custom = ix && typeof ix[1] === "object" && ix[1] !== null ? (ix[1] as { Custom?: unknown }).Custom : undefined;
  if (typeof custom === "number") return { text: programErrorText(program, custom) ?? "A program on Solana refused it, so nothing changed hands.", code: shortCode(program, custom) };
  const name = ix ? String(ix[1]) : typeof err === "string" ? err : JSON.stringify(err);
  if (/InsufficientFunds/i.test(name)) return { text: "There wasn't enough to cover it, so nothing changed hands.", code: name.slice(0, 40) };
  return { text: "Solana refused it, so nothing changed hands.", code: (name ?? "").slice(0, 40) || null };
}
