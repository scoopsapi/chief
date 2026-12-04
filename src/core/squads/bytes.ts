// Borsh-style byte writing and reading for the Squads and guard encoders. Plain Uint8Array and DataView only (no
// Buffer), so it runs in Cloudflare Workers. Adapted from the author's follow build (its `W` writer).
import { getAddressDecoder, getAddressEncoder, type Address } from "@solana/kit";

const addrEnc = getAddressEncoder();
const addrDec = getAddressDecoder();

export class Writer {
  private parts: Uint8Array[] = [];
  bytes(a: ArrayLike<number>): this {
    this.parts.push(Uint8Array.from(a));
    return this;
  }
  u8(v: number): this {
    if (!Number.isInteger(v) || v < 0 || v > 0xff) throw new RangeError(`u8 out of range: ${v}`);
    return this.bytes([v]);
  }
  u16(v: number): this {
    if (!Number.isInteger(v) || v < 0 || v > 0xffff) throw new RangeError(`u16 out of range: ${v}`);
    return this.bytes([v & 0xff, v >> 8]);
  }
  u32(v: number): this {
    if (!Number.isInteger(v) || v < 0 || v > 0xffff_ffff) throw new RangeError(`u32 out of range: ${v}`);
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v, true);
    return this.bytes(b);
  }
  u64(v: bigint | number): this {
    const n = BigInt(v);
    if (n < 0n || n >= 1n << 64n) throw new RangeError(`u64 out of range: ${v}`);
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, n, true);
    return this.bytes(b);
  }
  i64(v: bigint | number): this {
    const n = BigInt(v);
    if (n < -(1n << 63n) || n >= 1n << 63n) throw new RangeError(`i64 out of range: ${v}`);
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigInt64(0, n, true);
    return this.bytes(b);
  }
  u128(v: bigint): this {
    if (v < 0n || v >= 1n << 128n) throw new RangeError(`u128 out of range: ${v}`);
    return this.u64(v & ((1n << 64n) - 1n)).u64(v >> 64n);
  }
  bool(v: boolean): this {
    return this.u8(v ? 1 : 0);
  }
  pubkey(a: Address | string): this {
    return this.bytes(addrEnc.encode(a as Address));
  }
  /** Borsh Vec<T>: u32 length, then each item. */
  vec<T>(items: readonly T[], f: (w: Writer, item: T) => void): this {
    this.u32(items.length);
    for (const i of items) f(this, i);
    return this;
  }
  /** Borsh Vec<u8>: u32 length, then the bytes. */
  vecU8(a: ArrayLike<number>): this {
    this.u32(a.length);
    return this.bytes(a);
  }
  /** Borsh Option<T>: 0, or 1 then the value. */
  opt<T>(v: T | null | undefined, f: (w: Writer, item: T) => void): this {
    if (v === null || v === undefined) return this.u8(0);
    this.u8(1);
    f(this, v);
    return this;
  }
  done(): Uint8Array {
    const n = this.parts.reduce((s, p) => s + p.length, 0);
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of this.parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }
}

/** Reads Borsh values in order; every read is bounds-checked and throws past the end. */
export class Reader {
  private view: DataView;
  constructor(
    readonly data: Uint8Array,
    public at = 0,
  ) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }
  private need(n: number): number {
    const o = this.at;
    if (o + n > this.data.length) throw new RangeError(`read past the end (${o} + ${n} > ${this.data.length})`);
    this.at = o + n;
    return o;
  }
  bytes(n: number): Uint8Array {
    const o = this.need(n);
    return this.data.slice(o, o + n);
  }
  u8(): number {
    return this.view.getUint8(this.need(1));
  }
  u16(): number {
    return this.view.getUint16(this.need(2), true);
  }
  u32(): number {
    return this.view.getUint32(this.need(4), true);
  }
  u64(): bigint {
    return this.view.getBigUint64(this.need(8), true);
  }
  i64(): bigint {
    return this.view.getBigInt64(this.need(8), true);
  }
  u128(): bigint {
    const lo = this.u64();
    return lo + (this.u64() << 64n);
  }
  bool(): boolean {
    const v = this.u8();
    if (v > 1) throw new RangeError(`bad bool ${v}`);
    return v === 1;
  }
  pubkey(): Address {
    return addrDec.decode(this.bytes(32));
  }
  vec<T>(f: (r: Reader) => T): T[] {
    const n = this.u32();
    if (n > this.data.length) throw new RangeError(`vec length ${n} too long`);
    const out: T[] = [];
    for (let i = 0; i < n; i++) out.push(f(this));
    return out;
  }
  vecU8(): Uint8Array {
    return this.bytes(this.u32());
  }
  opt<T>(f: (r: Reader) => T): T | null {
    const tag = this.u8();
    if (tag === 0) return null;
    if (tag !== 1) throw new RangeError(`bad option tag ${tag}`);
    return f(this);
  }
  get left(): number {
    return this.data.length - this.at;
  }
}

export const hexOf = (b: ArrayLike<number>) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export function fromHex(h: string): Uint8Array {
  if (!/^(?:[0-9a-f]{2})*$/.test(h)) throw new RangeError("bad hex");
  return Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
}
export const sameBytes = (a: ArrayLike<number>, b: ArrayLike<number>) => a.length === b.length && Array.from(a).every((x, i) => x === b[i]);
