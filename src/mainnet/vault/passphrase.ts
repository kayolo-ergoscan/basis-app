// Passphrase rules: NFKC, at least 12 code points, and (round 9, A4) not easy to guess: a rough estimate of at least
// MIN_PASSPHRASE_BITS bits, after what a guesser tries first (one character over and over, a block repeated, a keyboard
// or alphabet run, a common password inside). The grade is a hint for the UI (codes, no texts). The rule applies to a
// new passphrase only (a new key, a key imported under a new passphrase): a key already in this browser, or in a backup
// file, opens with the passphrase it has. Nothing here keeps or logs the passphrase.
import { MIN_PASSPHRASE_LENGTH } from "./constants";

export type PassphraseIssue = "too-short" | "weak" | "one-kind" | "repeats" | "sequence" | "common";

/** The estimate a new passphrase must reach (the grade "fair" and up): 12 random lowercase letters and a space give
 *  57, twelve characters of one block or a common password with a few digits do not. */
export const MIN_PASSPHRASE_BITS = 50;

export interface PassphraseCheck {
  /** Meets the minimum length and is not too easy to guess ("weak"). */
  ok: boolean;
  /** Code points after NFKC normalisation. */
  length: number;
  /** 0 too short, 1 weak … 4 strong (a rough estimate, never a promise). */
  strength: 0 | 1 | 2 | 3 | 4;
  issues: PassphraseIssue[];
}

/** The form that is fed to PBKDF2 (as UTF-8): Unicode NFKC, nothing trimmed. */
export function normalizePassphrase(p: string): string {
  return p.normalize("NFKC");
}

const COMMON = [
  "password", "passw0rd", "qwerty", "123456", "111111", "letmein", "iloveyou", "admin", "welcome", "monkey", "dragon",
  "football", "sunshine", "princess", "trustno1", "abc123", "secret", "bitcoin", "crypto", "wallet", "ergo", "basis",
  "mainnet", "пароль", "йцукен", "qwertz", "azerty",
  // round 9 (A4): more of the first guesses (words of 5 letters and more, so plain phrases are not caught by accident)
  "123123", "121212", "654321", "000000", "1q2w3e", "zaq12wsx", "asdfgh", "zxcvbn", "master", "shadow", "superman",
  "batman", "starwars", "freedom", "whatever", "summer", "winter", "hunter", "killer", "michael", "charlie", "jordan",
  "access", "login", "changeme", "default", "satoshi", "nakamoto", "ethereum", "солнышко", "любовь", "привет",
];

/** The common passwords that are whole words of the passphrase (one entry per time it is said): its runs of letters or
 *  digits ("Password12345!" → "password", "12345"), and its runs of both ("trustno1", "abc123", "passw0rd"). */
function commonWordsOf(p: string): string[] {
  const lower = p.toLowerCase();
  const runs = lower.match(/[\p{L}\p{N}]+/gu) ?? [];
  const out: string[] = [];
  for (const run of runs) {
    if (COMMON.includes(run)) { out.push(run); continue; }
    for (const part of run.match(/\p{L}+|\p{N}+/gu) ?? []) if (COMMON.includes(part)) out.push(part);
  }
  return out;
}

/** The shortest block the whole passphrase repeats at least twice, the last time maybe cut short (its length when it
 *  repeats none): "ab12ab12ab12" → 4, "abcabcabcab" → 3. */
function periodOf(chars: readonly string[]): number {
  const n = chars.length;
  for (let p = 1; p <= n / 2; p++) {
    let same = true;
    for (let i = p; i < n && same; i++) same = chars[i] === chars[i - p];
    if (same) return p;
  }
  return n;
}
const SEQUENCES = ["abcdefghijklmnopqrstuvwxyz", "qwertyuiopasdfghjklzxcvbnm", "01234567890", "абвгдеёжзийклмнопрстуфхцчшщъыьэюя", "йцукенгшщзхъфывапролджэячсмитьбю"];

function hasSequence(p: string): boolean {
  const s = p.toLowerCase();
  for (const seq of SEQUENCES) {
    const back = [...seq].reverse().join("");
    for (let i = 0; i + 4 <= seq.length; i++) if (s.includes(seq.slice(i, i + 4)) || s.includes(back.slice(i, i + 4))) return true;
  }
  return false;
}

export function checkPassphrase(input: string): PassphraseCheck {
  const p = normalizePassphrase(typeof input === "string" ? input : "");
  const chars = [...p];
  const length = chars.length;
  const issues: PassphraseIssue[] = [];
  if (length < MIN_PASSPHRASE_LENGTH) issues.push("too-short");
  const kinds = { lower: false, upper: false, digit: false, space: false, symbol: false, letter: false, other: false };
  for (const c of chars) {
    if (c >= "a" && c <= "z") kinds.lower = true;
    else if (c >= "A" && c <= "Z") kinds.upper = true;
    else if (c >= "0" && c <= "9") kinds.digit = true;
    else if (/\s/u.test(c)) kinds.space = true;
    else if (c >= "!" && c <= "~") kinds.symbol = true;
    else if (/\p{L}/u.test(c)) kinds.letter = true;
    else kinds.other = true;
  }
  const pool = (kinds.lower ? 26 : 0) + (kinds.upper ? 26 : 0) + (kinds.digit ? 10 : 0) + (kinds.space ? 1 : 0) + (kinds.symbol ? 33 : 0) + (kinds.letter ? 33 : 0) + (kinds.other ? 100 : 0);
  let bits = length * Math.log2(Math.max(pool, 2));
  if (Object.values(kinds).filter(Boolean).length <= 1 && length > 0) issues.push("one-kind");
  const period = periodOf(chars);
  if (length > 0 && (new Set(chars).size < Math.max(4, length / 3) || period < length)) {
    issues.push("repeats");
    bits *= 0.5;
    // a block said over and over is worth that block (and a little for how many times)
    if (period < length) bits = Math.min(bits, period * Math.log2(Math.max(pool, 2)) + Math.log2(length / period));
  }
  if (hasSequence(p)) {
    issues.push("sequence");
    bits *= 0.8;
  }
  // a common password counts as a whole word only (round 9 review, item 7: "ergonomic" is not "ergo", "secretary" is
  // not "secret"), and is worth what picking it from the list is worth, not what its letters would be
  const common = commonWordsOf(p);
  if (common.length > 0) {
    issues.push("common");
    const perChar = Math.log2(Math.max(pool, 2));
    const pick = Math.log2(2 * COMMON.length);
    bits = Math.max(pick * common.length, bits - common.reduce((s, w) => s + Math.max(0, [...w].length * perChar - pick), 0));
  }
  const long = length >= MIN_PASSPHRASE_LENGTH;
  if (long && bits < MIN_PASSPHRASE_BITS) issues.push("weak");
  const ok = long && bits >= MIN_PASSPHRASE_BITS;
  const strength: PassphraseCheck["strength"] = !long ? 0 : bits < MIN_PASSPHRASE_BITS ? 1 : bits < 70 ? 2 : bits < 90 ? 3 : 4;
  return { ok, length, strength, issues };
}
