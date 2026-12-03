// What went wrong with one request, in the words the wallet needs (design §6.3). Every answer of the front is read
// here: the status, the tracker's own reason (cut to 300 characters, always shown as plain text), and for a 429 when
// to try again. Nothing here retries: polls back off (`backoffMs`), user actions show the wait and a "Try again".
import type { RawAnswer } from "../../chain/ours/raw";
import { OURS_POLL } from "../../chain/ours";

export type ProblemKind =
  | "busy"          // 429 from the front's rate limits: retry later (per-IP buckets are shared by a household)
  | "cap"           // 429 naming a note cap of the tracker (server.notes_max_*): the reason says which
  | "restarting"    // 503 on /reserves/create: the tracker is starting (about 10 minutes)
  | "low-funds"     // 503 on /redemption/build: the tracker keeps its commit funds
  | "unavailable"   // 502 / 503 / 504 otherwise
  | "waiting-chain" // 409 on /redemption/build (round 5, C8): an earlier redemption waits for 2 confirmations
  | "replaced"      // 409 on /redemption/submit: the build is unknown, expired or used (maybe by an earlier attempt)
  | "stale-ts"      // 409 on /redemption/build: request_timestamp not after this receiver's previous one (previousTs)
  | "reopen-blocked" // 409 reserve_reopen_blocked on /reserves/create (round 7, N9): this key already had redemptions
  | "note-cover"    // 409 on POST /notes (round 9, server.notes_require_full_collateral): the note would raise the debt above the reserve
  | "pair-pending"  // 409 on POST /notes (round 9, BT-07.1): a redemption of this pair waits for the chain (txId, waiting)
  | "conflict"      // 409 otherwise (no active reserve, reserve in refund, two reserves …): the reason says which
  | "future-ts"     // 400 "Future timestamp": the note is later than the tracker's clock
  | "past-ts"       // 400 "Past timestamp": not after the pair's last note
  | "stale-first"   // 400 on POST /notes (round 9, server.notes_new_pair_max_age_secs): a pair's first note signed too long ago
  | "not-point"     // 400 on POST /notes (round 9): the recipient key is not a point of the curve
  | "clock-skew"    // 400 on /redemption/build: request_timestamp more than 120 s from the tracker's clock (trackerNowMs)
  | "not-first"     // 400 failed_not_oldest_note on /redemption/build: the reserve cannot pay every note, an earlier debt goes first
  | "submit-unknown" // 500 on /redemption/submit "the node did not answer": it may be mined, the tracker follows it
  | "not-submitted" // 500 on /redemption/submit "did not accept" / "did not submit it": nothing was broadcast
  | "refused"       // 400 or 2xx success:false: the reason says why
  | "not-found"     // 404
  | "too-large"     // 413, or a body the wallet refused to send because the front would refuse it
  | "timeout" | "network" | "aborted"
  | "shape"         // an answer the wallet cannot read
  | "http";         // any other status

export interface Problem {
  kind: ProblemKind;
  status: number | null;
  /** The server's words (tracker or node), ≤ 300 characters; "" when it gave none. Render as text, never as HTML. */
  reason: string;
  /** For busy: wait this long before asking again (Retry-After, else the poll backoff). */
  retryInMs: number | null;
  /** For waiting-chain: the redemption the tracker waits for. */
  txId: string | null;
  /** For clock-skew: the tracker's clock (ms) as its answer names it. */
  trackerNowMs?: number;
  /** For stale-ts: the receiver's previous build request timestamp (ms) the tracker remembers. */
  previousTs?: number;
  /** For note-cover: the issuer's outstanding debt in `denom` after the note, and what its reserve holds there (null:
   *  no reserve), raw units (nanoERG for ERG), as the tracker counts them. */
  cover?: { denom: string; debt: bigint; held: bigint | null };
  /** For pair-pending: what the tracker waits for (the end of its reason): the redemption is in no block yet ("chain"),
   *  found on chain and not deep enough ("found"), not seen for a while ("missing"), or applied while the tracker's tree
   *  is out of step with the chain ("mismatch"). The redemption is `txId`. */
  waiting?: "chain" | "found" | "missing" | "mismatch";
  /** For stale-first: the tracker's limit and the note's age, in seconds. */
  age?: { maxSecs: number; secs: number };
}

export type WalletRoute =
  | "state" | "pending-tx" | "reserves-of" | "key-status" | "pair-note"
  | "notes" | "reserves-create" | "build" | "submit" | "broadcast" | "v1";

const cut = (s: string) => (s.length > 300 ? s.slice(0, 299) + "…" : s);

/** The server's own words in an error body: the tracker's `{success:false, error}` or the node's `{error, reason, detail}`. */
export function reasonOf(text: string): string {
  return cut(fullReasonOf(text));
}

/** reasonOf before the cut: a few of the tracker's reasons say what matters after 300 characters. */
function fullReasonOf(text: string): string {
  let j: unknown;
  try { j = JSON.parse(text); } catch { return ""; }
  if (typeof j !== "object" || j === null || Array.isArray(j)) return typeof j === "string" ? j : "";
  const o = j as Record<string, unknown>;
  if (typeof o.error === "string" && o.error && o.success === false) return o.error;
  const parts = [o.reason, o.detail].filter((x): x is string => typeof x === "string" && x.trim() !== "");
  if (parts.length) return parts.join(": ");
  if (typeof o.error === "string") return o.error;
  return "";
}

const TX_ID = /\b([0-9a-f]{64})\b/i;
/** The tracker names the redemption it waits for as "redemption <tx id>"; other 64-hex ids (a reserve) may come first. */
const WAITING_TX = /redemption\s+([0-9a-fA-F]{64})\b/;
/** Build 400 (redemption_build.rs, BUILD_REQUEST_MAX_SKEW_MS): "… more than 120 s away from the tracker's clock (<ms> ms)". */
const SKEW = /more than \d+ s away from the tracker's clock \((\d{1,16}) ms\)/i;
/** Build 409: "… is not greater than this recipient's previous build request (<ms>): sign every build request …". */
const NOT_GREATER = /not greater than this\s+recipient's previous build\s+request \((\d{1,16})\)/i;
/** POST /notes 409, round 9 (api.rs coverage_refusal, `server.notes_require_full_collateral`): "issuer <pk>: this note
 *  would raise the outstanding debt in <denom> to <debt>, above the <held> its reserve holds (…)", or "…, and there is no
 *  reserve in that denomination (…)". */
const COVER = /would raise the outstanding debt in (erg|token:[0-9a-f]{64}) to (\d{1,20}), (?:above the (\d{1,20}) its\s+reserve holds|and there is no\s+reserve)/i;
/** POST /notes 409, round 9 (BT-07.1): "the note of issuer <pk> to <pk> in <denom>: <waiting_reason>". The reason runs
 *  past the 300-character cut, so only its own part is kept: "redemption <tx id> …" up to the end. */
const PAIR_PENDING = /^the note of issuer [0-9a-f]{66} to [0-9a-f]{66} in (?:erg|token:[0-9a-f]{64}): (redemption ([0-9a-f]{64})\b[\s\S]*)$/i;
/** POST /notes 400, round 9 (stale_new_pair_refusal): "… must be signed within <max> s of the tracker's clock;
 *  timestamp <ts> is <age> s old (server.notes_new_pair_max_age_secs)". */
const STALE_FIRST = /signed within (\d{1,12}) s of the tracker's clock; timestamp \d{1,20} is (\d{1,15}) s old/i;
/** POST /notes 400, round 9: the recipient must be a point of secp256k1. */
const NOT_POINT = /^recipient_pubkey is not a valid compressed secp256k1/i;

/** What the tracker waits for, from the end of its reason (redemption_confirmer::waiting_reason). */
function waitingOf(r: string): NonNullable<Problem["waiting"]> {
  if (/out of step with the\s+chain/i.test(r)) return "mismatch";
  if (/was found on chain/i.test(r)) return "found";
  if (/has not been seen in a mempool/i.test(r)) return "missing";
  return "chain";
}

/** Submit 500, round 5b (F7): only these two are definite; "the node did not answer …" may still be mined. */
const SUBMIT_DEFINITE = /did not accept redemption|so it did not submit it/i;
const SUBMIT_UNKNOWN = /did not answer for redemption/i;

/** The poll backoff after `failures` failed answers in a row: 30 s, 60 s, … 10 min (OURS_POLL). */
export function backoffMs(failures: number): number {
  if (failures <= 0) return 0;
  return Math.min(OURS_POLL.backoffMaxMs, OURS_POLL.backoffBaseMs * 2 ** (failures - 1));
}

/** Null for a 2xx answer; otherwise what went wrong. `failures` counts the failed answers before this one (backoff). */
export function problemOf(route: WalletRoute, a: RawAnswer, failures = 0): Problem | null {
  if (!a.ok) return { kind: a.kind, status: null, reason: "", retryInMs: a.kind === "aborted" ? null : backoffMs(failures + 1), txId: null };
  const s = a.status;
  if (s >= 200 && s < 300) return null;
  const full = fullReasonOf(a.text);
  const reason = cut(full);
  const p = (kind: ProblemKind, extra: Partial<Problem> = {}): Problem => ({ kind, status: s, reason, retryInMs: null, txId: null, ...extra });
  if (s === 429) {
    if (/server\.notes_max_/i.test(reason)) return p("cap");
    return p("busy", { retryInMs: a.retryAfterMs ?? backoffMs(failures + 1) });
  }
  if (s === 500 && route === "submit") {
    if (SUBMIT_UNKNOWN.test(reason)) return p("submit-unknown");
    if (SUBMIT_DEFINITE.test(reason)) return p("not-submitted");
  }
  if (s === 503 || s === 502 || s === 504) {
    if (route === "reserves-create") return p("restarting");
    if (route === "build" && /commit|fee fund|fee box|floor/i.test(reason)) return p("low-funds");
    return p("unavailable", { retryInMs: a.retryAfterMs ?? backoffMs(failures + 1) });
  }
  if (s === 409) {
    if (route === "build" && /waiting for the\s+chain/i.test(reason)) return p("waiting-chain", { txId: (reason.match(WAITING_TX)?.[1] ?? reason.match(TX_ID)?.[1] ?? "").toLowerCase() || null });
    const stale = route === "build" ? NOT_GREATER.exec(reason) : null;
    if (stale) return p("stale-ts", { previousTs: Number(stale[1]) });
    if (route === "submit") return p("replaced");
    if (route === "reserves-create" && /^reserve_reopen_blocked\b/i.test(reason)) return p("reopen-blocked");
    if (route === "notes") {
      const cover = /server\.notes_require_full_collateral/i.test(full) ? COVER.exec(full) : null;
      if (cover) return p("note-cover", { reason: cut(full.replace(/^issuer [0-9a-f]{66}: /i, "")), cover: { denom: cover[1].toLowerCase(), debt: BigInt(cover[2]), held: cover[3] === undefined ? null : BigInt(cover[3]) } });
      const pend = PAIR_PENDING.exec(full);
      if (pend) return p("pair-pending", { reason: cut(pend[1]), txId: pend[2].toLowerCase(), waiting: waitingOf(pend[1]) });
    }
    return p("conflict");
  }
  if (s === 400) {
    const skew = route === "build" ? SKEW.exec(reason) : null;
    if (skew) return p("clock-skew", { trackerNowMs: Number(skew[1]) });
    if (route === "build" && /^failed_not_oldest_note\b/i.test(reason)) return p("not-first");
    if (/^future timestamp/i.test(reason)) return p("future-ts");
    if (/^past timestamp/i.test(reason)) return p("past-ts");
    if (route === "notes") {
      const stale = /server\.notes_new_pair_max_age_secs/i.test(full) ? STALE_FIRST.exec(full) : null;
      if (stale) return p("stale-first", { age: { maxSecs: Number(stale[1]), secs: Number(stale[2]) } });
      if (NOT_POINT.test(full)) return p("not-point");
    }
    return p("refused");
  }
  if (s === 404) return p("not-found");
  if (s === 413) return p("too-large");
  return p("http");
}

/** A problem the wallet found itself, before or after a request (a body too large, an answer it cannot read). */
export const localProblem = (kind: ProblemKind, reason = ""): Problem => ({ kind, status: null, reason: cut(reason), retryInMs: null, txId: null });
