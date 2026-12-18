/**
 * Cognito's SRP-6a (USER_SRP_AUTH), written with native BigInt and Web Crypto so the app needs no
 * new dependency. The password never leaves the device: Cognito gets A, then a signature that proves
 * the password without containing it.
 *
 * It follows AWS's own helper (Apache 2.0, amplify-js `utils/srp`) step by step: the 3072-bit group
 * from RFC 5054 with g = 2, k = H(pad(N) | pad(g)), u = H(pad(A) | pad(B)),
 * x = H(pad(salt) | H(poolName | userId | ":" | password)), S = (B - k g^x)^(a + u x) mod N, and HKDF
 * with the info "Caldera Derived Key" and byte 1. `srp.test.ts` proves the maths against a server-side
 * verifier and pins the values; it was also checked once against AWS's helper with the same `a`.
 */

const N_HEX =
  'FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74020BBEA63B139B22514A08798E3404DD' +
  'EF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED' +
  'EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3DC2007CB8A163BF0598DA48361C55D39A69163FA8FD24CF5F' +
  '83655D23DCA3AD961C62F356208552BB9ED529077096966D670C354E4ABC9804F1746C08CA18217C32905E462E36CE3B' +
  'E39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9DE2BCBF6955817183995497CEA956AE515D2261898FA0510' +
  '15728E5A8AAAC42DAD33170D04507A33A85521ABDF1CBA64ECFB850458DBEF0A8AEA71575D060C7DB3970F85A6E1E4C7' +
  'ABF5AE8CDB0933D71E8C94E04A25619DCEE3D2261AD2EE6BF12FFA06D98A0864D87602733EC86A64521F2B18177B200C' +
  'BBE117577A615D6C770988C0BAD946E208E24FA074E5AB3143DB5BFCE0FD108E4B82D120A93AD2CAFFFFFFFFFFFFFFFF';

export const SRP_N = BigInt(`0x${N_HEX}`);
export const SRP_G = 2n;

const encoder = new TextEncoder();

export function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n;
  let b = ((base % mod) + mod) % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    e >>= 1n;
    b = (b * b) % mod;
  }
  return result;
}

/** Even-length hex of a positive number, with "00" in front when the top bit is set (Java's toByteArray). */
export function padHex(n: bigint): string {
  let hex = n.toString(16);
  if (hex.length % 2 !== 0) hex = `0${hex}`;
  if (/^[89a-f]/i.test(hex)) hex = `00${hex}`;
  return hex;
}

export function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  if (hex.length % 2 !== 0 || /[^0-9a-f]/i.test(hex)) throw new Error('bad hex');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s;
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

async function sha256(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', data));
}

async function hmac(key: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}

/** SHA-256 of the bytes a hex string stands for, as 64 hex characters. */
export async function hashHex(hex: string): Promise<string> {
  return bytesToHex(await sha256(hexToBytes(hex)));
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const padded = b64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let raw = '';
  for (const b of bytes) raw += String.fromCharCode(b);
  return btoa(raw);
}

/** A random 1024-bit secret `a` (128 bytes, as AWS's helper uses). */
export function randomA(): bigint {
  const bytes = new Uint8Array(128);
  crypto.getRandomValues(bytes);
  return BigInt(`0x${bytesToHex(bytes)}`);
}

export interface SrpClient {
  a: bigint;
  A: bigint;
  /** SRP_A as Cognito wants it (plain hex). */
  srpA: string;
}

export function startSrp(a: bigint = randomA()): SrpClient {
  const A = modPow(SRP_G, a, SRP_N);
  if (A % SRP_N === 0n) throw new Error('A mod N is 0');
  return { a, A, srpA: A.toString(16) };
}

/** k = H(pad(N) | pad(g)), computed once. */
let kPromise: Promise<bigint> | null = null;
export function srpK(): Promise<bigint> {
  kPromise ??= hashHex(padHex(SRP_N) + padHex(SRP_G)).then((h) => BigInt(`0x${h}`));
  return kPromise;
}

/** "Tue Dec 16 09:05:03 UTC 2026": day not padded, time padded, English names, UTC. */
export function srpTimestamp(date: Date): string {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const p = (n: number) => String(n).padStart(2, '0');
  return `${days[date.getUTCDay()]} ${months[date.getUTCMonth()]} ${date.getUTCDate()} ${p(date.getUTCHours())}:${p(date.getUTCMinutes())}:${p(date.getUTCSeconds())} UTC ${date.getUTCFullYear()}`;
}

/** The 16-byte key both sides derive. */
export async function passwordKey(opts: {
  client: SrpClient;
  poolName: string;
  userId: string;
  password: string;
  srpB: string;
  salt: string;
}): Promise<Uint8Array<ArrayBuffer>> {
  const B = BigInt(`0x${opts.srpB}`);
  if (B % SRP_N === 0n) throw new Error('B mod N is 0');
  const salt = BigInt(`0x${opts.salt}`);
  const k = await srpK();
  const u = BigInt(`0x${await hashHex(padHex(opts.client.A) + padHex(B))}`);
  if (u === 0n) throw new Error('u is 0');
  const userHash = bytesToHex(await sha256(encoder.encode(`${opts.poolName}${opts.userId}:${opts.password}`)));
  const x = BigInt(`0x${await hashHex(padHex(salt) + userHash)}`);
  const base = B - k * modPow(SRP_G, x, SRP_N);
  const S = modPow(base, opts.client.a + u * x, SRP_N);
  const info = concat(encoder.encode('Caldera Derived Key'), new Uint8Array([1]));
  const prk = await hmac(hexToBytes(padHex(u)), hexToBytes(padHex(S)));
  return (await hmac(prk, info)).slice(0, 16);
}

/** The PASSWORD_VERIFIER answer. */
export async function passwordClaim(opts: {
  client: SrpClient;
  poolName: string;
  userId: string;
  password: string;
  srpB: string;
  salt: string;
  secretBlock: string;
  now: Date;
}): Promise<{ PASSWORD_CLAIM_SECRET_BLOCK: string; PASSWORD_CLAIM_SIGNATURE: string; TIMESTAMP: string }> {
  const key = await passwordKey(opts);
  const timestamp = srpTimestamp(opts.now);
  const message = concat(
    encoder.encode(opts.poolName),
    encoder.encode(opts.userId),
    base64ToBytes(opts.secretBlock),
    encoder.encode(timestamp),
  );
  const signature = bytesToBase64(await hmac(key, message));
  return { PASSWORD_CLAIM_SECRET_BLOCK: opts.secretBlock, PASSWORD_CLAIM_SIGNATURE: signature, TIMESTAMP: timestamp };
}
