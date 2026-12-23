// The wallet by people (stage 1): what each payer's note comes to now, the two sums on Home («You can take», «You can
// pay») and how sure they are. Pure: no React, no network. Nothing here is a new rule of the money: a note's figures are
// flows' noteView, what a reserve can still pay is ergRedeemMax / tokenRedeemMax (as on Redeem), whose reserve is whose
// is trackedGate and one reserve per key is Pay's rule. What was not read is said to be not read, never counted as 0.
import {
  REDEEM_MIN, WATCH_POLLED, checkPreviousNote, ergRedeemMax, noteView, reserveLife, tokenRedeemMax, watchedDenoms,
  type NoteView, type TrackedGate, type WatchedIssuer,
} from "@/mainnet/flows";
import { parseStoredNote, tokenIdOf, type Denomination } from "@/mainnet/tx";
import { boundToUs, type TrackedReserve } from "@/chain/ours";
import type { Problem } from "@/mainnet/net";
import type { JournalEntry } from "@/mainnet/vault";
import type { InboxItem } from "./inbox";
import { entryDenom } from "./denom";

/** An answer as the poller keeps it (data.ts Snap): `value` with a `problem` is the last good answer after a failed read. */
export interface Answer<T> { value: T | null; at: number | null; problem: Problem | null }

// ─── one pair ───────────────────────────────────────────────────────────────────────────────────

export type PairRead =
  /** staleAt: a later read failed; the figures are of that time. */
  | { k: "note"; view: NoteView; staleAt: number | null }
  | { k: "none" }
  /** The answer cannot be read, or the issuer's signature does not match: never counted. */
  | { k: "bad" }
  | { k: "reading" }
  | { k: "failed"; problem: Problem }
  /** Past the payers the wallet asks about. */
  | { k: "skipped" };

/** A pair's answer (the note `issuer` signed to `recipient`), checked over the issuer's signature before it counts. */
export function readPair(a: Answer<string>, issuer: string, recipient: string, denom: Denomination, nowMs: number): PairRead {
  if (a.at === null) return a.problem ? { k: "failed", problem: a.problem } : { k: "reading" };
  const staleAt = a.problem ? a.at : null;
  // «no note» that could not be read again proves nothing by now
  if (a.value === null) return a.problem ? { k: "failed", problem: a.problem } : { k: "none" };
  try {
    const n = parseStoredNote(a.value);
    const c = checkPreviousNote(n, { issuer, recipient, accepted: 0n, serverNowMs: nowMs, ...(denom === "erg" ? {} : { denomination: denom }) });
    return c.ok ? { k: "note", view: noteView(n), staleAt } : { k: "bad" };
  } catch { return { k: "bad" }; }
}

// ─── the payers ─────────────────────────────────────────────────────────────────────────────────

export interface PayerRow { pk: string; name: string | null; denom: Denomination; watched: boolean; read: PairRead }
export interface InboxList { items: readonly InboxItem[]; refused: number; staleAt: number | null }
export interface PairKey { pk: string; denom: Denomination }

/**
 * The pairs that must be asked one by one: none while the signed list is here (it names every note to this key);
 * otherwise the watched payers, the first WATCH_POLLED of them. When the list held records that did not check out, the
 * watched payers missing from it are asked too: one of those records may have been theirs. `soon`: the signed list is
 * being read for the first time, so nobody is asked twice.
 */
export function pairsToAsk(watch: readonly WatchedIssuer[], inbox: InboxList | null, served: ReadonlySet<Denomination>, soon = false): PairKey[] {
  if (soon || (inbox && inbox.refused === 0)) return [];
  return watch.slice(0, WATCH_POLLED).flatMap((w) => watchedDenoms(w).map((denom) => ({ pk: w.pk, denom })))
    .filter((x) => served.has(x.denom) && !inbox?.items.some((i) => i.issuer === x.pk && i.denom === x.denom));
}

/** One row per payer and denomination: the signed list's (when it is here), then the watched payers it does not name.
 *  A watched denomination with nothing in it is left out when that payer has another line. */
export function payerRows(watch: readonly WatchedIssuer[], inbox: InboxList | null, served: ReadonlySet<Denomination>, read: (k: PairKey) => PairRead, soon = false): PayerRow[] {
  const nameOf = (pk: string) => watch.find((w) => w.pk === pk)?.name ?? null;
  const out: PayerRow[] = (inbox?.items ?? []).map((i) => ({
    pk: i.issuer, name: nameOf(i.issuer), denom: i.denom, watched: watch.some((w) => w.pk === i.issuer), read: { k: "note", view: i.view, staleAt: inbox!.staleAt },
  }));
  const asked = new Set(pairsToAsk(watch, inbox, served, soon).map((x) => `${x.pk}|${x.denom}`));
  for (const w of watch) {
    const rows = watchedDenoms(w)
      .filter((d) => !out.some((r) => r.pk === w.pk && r.denom === d))
      .map((d): PayerRow => ({
        pk: w.pk, name: w.name, denom: d, watched: true,
        read: soon ? { k: "reading" } : asked.has(`${w.pk}|${d}`) ? read({ pk: w.pk, denom: d }) : inbox && inbox.refused === 0 ? { k: "none" } : { k: "skipped" },
      }));
    const said = out.some((r) => r.pk === w.pk);
    const loud = rows.filter((r) => r.read.k !== "none" && !(r.read.k === "skipped" && r.denom !== "erg"));
    out.push(...(loud.length || said ? loud : rows.slice(0, 1)));
  }
  return out;
}

// ─── what can be taken ──────────────────────────────────────────────────────────────────────────

/** The payers' reserves from the tracker's one list of them; null while it is not read (or not read whole). */
export type Reserves = readonly TrackedReserve[] | null;
/** A payer's reserve in one denomination: undefined when the list is not here, null when it names none. */
export function payerReserve(all: Reserves, pk: string, denom: Denomination): TrackedReserve | null | undefined {
  if (all === null) return undefined;
  return all.find((r) => r.owner === pk && r.token === tokenIdOf(denom) && boundToUs(r)) ?? null;
}

export interface Take {
  /** What a redemption can take now. */
  amount: bigint;
  /** The note allows more than that because: the payer's reserve is not in the tracker's list, it holds less, or what is
   *  left is under the smallest redemption. "unread": the reserves were not read, so `amount` is the note's own figure. */
  why: null | "gone" | "short" | "small" | "unread";
}
export function takeOf(v: NoteView, denom: Denomination, r: TrackedReserve | null | undefined): Take {
  const min = denom === "erg" ? REDEEM_MIN : 1n;
  if (v.redeemableNow === 0n) return { amount: 0n, why: null };
  if (r === null) return { amount: 0n, why: "gone" };
  const max = r === undefined ? v.redeemableNow : (denom === "erg" ? ergRedeemMax : tokenRedeemMax)(v.redeemableNow, r.collateral, r.pendingRedemption).max;
  if (max < min) return { amount: 0n, why: v.redeemableNow < min ? "small" : "short" };
  return { amount: max, why: r === undefined ? "unread" : max < v.redeemableNow ? "short" : null };
}

export interface TakeSum {
  /** null: nothing was read, so there is no figure to show. */
  value: bigint | null;
  /** Promised, not recorded on Ergo yet (cannot be taken now). */
  waiting: bigint;
  /** Payers whose note could not be read or did not check out. */
  unread: number;
  /** Payers still being read. */
  reading: number;
  /** Every note to this key is in the figure (the signed list, whole). */
  whole: boolean;
  /** The figure holds answers of this time (a later read failed). */
  staleAt: number | null;
  /** The payers' reserves were not read: they may hold less. */
  reservesUnread: boolean;
}

/** «You can take»: the ERG notes only (amounts of other denominations are never added). */
export function takeSum(rows: readonly PayerRow[], inbox: InboxList | null, all: Reserves): TakeSum {
  const erg = rows.filter((r) => r.denom === "erg");
  let value = 0n, waiting = 0n, read = 0, unread = 0, reading = 0, reservesUnread = false;
  let staleAt = inbox?.staleAt ?? null;
  for (const r of erg) {
    if (r.read.k === "reading") reading++;
    else if (r.read.k === "failed" || r.read.k === "bad" || r.read.k === "skipped") unread++;
    else {
      read++;
      if (r.read.k !== "note") continue;
      const t = takeOf(r.read.view, r.denom, payerReserve(all, r.pk, r.denom));
      value += t.amount;
      if (t.why === "unread") reservesUnread = true;
      const v = r.read.view;
      if (v.outstanding > v.redeemableNow) waiting += v.outstanding - v.redeemableNow;
      if (r.read.staleAt !== null && (staleAt === null || r.read.staleAt < staleAt)) staleAt = r.read.staleAt;
    }
  }
  const whole = inbox !== null && inbox.refused === 0;
  return { value: read === 0 && !whole ? null : value, waiting, unread, reading, whole: whole && unread === 0 && reading === 0, staleAt, reservesUnread };
}

// ─── what can be paid ───────────────────────────────────────────────────────────────────────────

export type Payable =
  | { k: "amount"; value: bigint; collateral: bigint; debt: bigint; staleAt: number | null }
  /** No new payments while the reserve is on its way back. */
  | { k: "refund"; open: boolean; unlockAt: number; collateral: bigint; debt: bigint; staleAt: number | null }
  /** The tracker takes payments only from a key with exactly one reserve in the denomination (Pay's rule). */
  | { k: "several"; n: number }
  | { k: "none" }
  | { k: "creating"; state: JournalEntry["state"] }
  | { k: "unproven" } | { k: "unchecked" }
  | { k: "reading" }
  | { k: "failed"; problem: Problem };

/** ERG promised in this browser after the tracker's figure was read: its debt cannot hold it yet. */
export function signedSince(entries: readonly JournalEntry[], pub: string, at: number): bigint {
  let s = 0n;
  for (const e of entries) {
    if (e.pub !== pub || e.kind !== "note" || e.state === "failed" || e.state === "abandoned" || e.createdAt <= at || entryDenom(e) !== "erg") continue;
    try { s += BigInt(String(e.meta.added ?? "0")); } catch { /* an entry without its amount */ }
  }
  return s;
}

/** «You can pay»: the key's own proven ERG reserve less what is promised from it, never below 0. */
export function payable(o: { gate: Answer<TrackedGate<TrackedReserve>>; listed: readonly TrackedReserve[] | null; entries: readonly JournalEntry[]; pub: string; height: number | null; creating: JournalEntry["state"] | null }): Payable {
  const g = o.gate;
  if (g.value === null || g.at === null) return g.problem ? { k: "failed", problem: g.problem } : { k: "reading" };
  const n = (o.listed ?? []).filter((r) => r.owner === o.pub && r.token === null).length;
  if (n > 1) return { k: "several", n };
  if (g.value.k === "none") return o.creating ? { k: "creating", state: o.creating } : g.problem ? { k: "failed", problem: g.problem } : { k: "none" };
  if (g.value.k !== "own") return { k: g.value.k };
  const r = g.value.r;
  const debt = r.debt + signedSince(o.entries, o.pub, g.at);
  const staleAt = g.problem ? g.at : null;
  const life = reserveLife(r.refundHeight, o.height);
  if (life.kind === "refund") return { k: "refund", open: life.clock.open, unlockAt: Number(life.clock.unlockAt), collateral: r.collateral, debt, staleAt };
  return { k: "amount", value: r.collateral > debt ? r.collateral - debt : 0n, collateral: r.collateral, debt, staleAt };
}

/** Promised from the reserve but not to anyone in the list (signed in another browser), in ERG; null when that cannot
 *  be told: a line was not read, or a redemption still waits for the chain. */
export function owedElsewhere(p: Payable, pending: bigint, owed: readonly (bigint | null)[]): bigint | null {
  if ((p.k !== "amount" && p.k !== "refund") || p.staleAt !== null || pending > 0n || owed.some((x) => x === null)) return null;
  const known = owed.reduce<bigint>((s, x) => s + (x ?? 0n), 0n);
  return p.debt > known ? p.debt - known : 0n;
}
