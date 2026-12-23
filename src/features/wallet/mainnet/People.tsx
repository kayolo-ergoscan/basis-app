// The people of the wallet: who pays this key and whom it pays, read once for Home, Receive and a person's page, and the
// lines they are shown as. The figures come from people.ts; the reads are the wallet's own (data.ts), at its own pace.
import { useMemo, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { getLang, useT } from "@/app/lang";
import { Icon, KeySeal, int, short } from "@/ui";
import { WATCH_POLLED, blocksToDays, owedOnNote, reserveLife, type NoteView, type TrackedGate, type WatchedIssuer } from "@/mainnet/flows";
import type { Denomination } from "@/mainnet/tx";
import { blocksNewT1In, type JournalEntry } from "@/mainnet/vault";
import type { TrackedReserve } from "@/chain/ours";
import { useMw } from "./ctx";
import { personLabel } from "./ui";
import { R, net, useResource, useResources, useWatchList, type View } from "./data";
import { Amt, UNKNOWN_DENOM, amtText, entryDenom, servedDenoms, type EntryDenom } from "./denom";
import { newestNotes } from "./Activity";
import { pairsToAsk, payable, payerReserve, payerRows, readPair, takeOf, takeSum, type Payable, type PayerRow, type Reserves, type Take, type TakeSum } from "./people";
import type { Known } from "./Pick";
import { useInbox, useInboxSeen, type Inbox } from "./useInbox";

const PAIR_EVERY_MS = 120_000;

/** «14:05» (with the day when it is not today): when a figure was read. */
export function clockOf(ms: number): string {
  const l = getLang() === "ru" ? "ru-RU" : "en-GB";
  const d = new Date(ms);
  const time = d.toLocaleTimeString(l, { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString(l, { day: "numeric", month: "short" })}, ${time}`;
}

/** Where a person's page is: the key sits after #, so it reaches no server. */
export const personLink = (pk: string): string => `/wallet/mainnet/person#k=${pk}`;

// ─── the payers ─────────────────────────────────────────────────────────────────────────────────

export interface Payers {
  inbox: Inbox;
  watch: WatchedIssuer[];
  updateWatch: (fn: (l: WatchedIssuer[]) => WatchedIssuer[]) => void;
  served: ReadonlySet<Denomination>;
  rows: PayerRow[];
  reserves: Reserves;
  sum: TakeSum;
  /** The payers' reserves are being read for the first time: the sum may still come down to what they hold. */
  checking: boolean;
}

export function usePayers(me: string): Payers {
  const inbox = useInbox(me);
  const [watch, updateWatch] = useWatchList(me);
  // the tokens the tracker takes now: only their pairs are asked (round 9 review, item 6); read last, below
  const collateral = useResource(R.collateral(), { enabled: false });
  const served = useMemo(() => servedDenoms(collateral.value), [collateral.value]);
  const list = inbox.state.k === "list" ? inbox.state.list : null;
  const soon = inbox.state.k === "reading";
  const keys = useMemo(() => pairsToAsk(watch, list, served, soon), [watch, list, served, soon]);
  const sources = useMemo(() => keys.map((k) => R.pair(k.pk, me, k.denom)), [keys, me]);
  const pairs = useResources(sources, PAIR_EVERY_MS);
  const rows = useMemo(() => payerRows(watch, list, served, (k) => {
    const i = keys.findIndex((x) => x.pk === k.pk && x.denom === k.denom);
    return i < 0 || !pairs[i] ? { k: "reading" } : readPair(pairs[i], k.pk, me, k.denom, net().clock.now());
  }, soon), [watch, list, served, keys, pairs, me, soon]);
  // what the payers' reserves hold: one answer for all of them, asked only while there is something to take
  const wanted = rows.some((r) => r.read.k === "note" && r.read.view.redeemableNow > 0n);
  const all = useResource(R.allReserves(), { everyMs: PAIR_EVERY_MS, enabled: wanted });
  const reserves: Reserves = all.problem ? null : all.value;
  useResource(R.collateral(), { everyMs: 300_000, enabled: !rows.some((r) => r.read.k === "reading") && (!wanted || all.at !== null || all.problem !== null) });
  const sum = useMemo(() => takeSum(rows, list, reserves), [rows, list, reserves]);
  return { inbox, watch, updateWatch, served, rows, reserves, sum, checking: wanted && reserves === null && !all.problem };
}

/** What can be taken from one payer now, and their reserve's figures. */
export function takeFrom(r: PayerRow, reserves: Reserves): { take: Take | null; reserve: TrackedReserve | null | undefined } {
  const reserve = payerReserve(reserves, r.pk, r.denom);
  return { take: r.read.k === "note" ? takeOf(r.read.view, r.denom, reserve) : null, reserve };
}

// ─── the key's own reserve ──────────────────────────────────────────────────────────────────────

export interface OwnMoney { pay: Payable; gate: View<TrackedGate<TrackedReserve>>; listed: readonly TrackedReserve[] | null; pending: bigint }

export function useOwnMoney(me: string, enabled = true): OwnMoney {
  const { height, entries } = useMw();
  // the key's own reserve, never one planted under it (wallet-t3 P2: the reserve screen's rule, trackedGateOf)
  // (its first read goes ahead of the polls that wait: it is the second sum of the screen)
  const gate = useResource(R.trackedGate(me), { everyMs: 120_000, enabled: enabled && !!me, first: "user" });
  // the list itself comes with the gate's answer (data.ts); asked on its own only when that did not bring it
  const listed = useResource(R.reservesOf(me), { everyMs: 180_000, enabled: enabled && (gate.at !== null || gate.problem !== null) });
  const creating = entries.find((e) => e.pub === me && blocksNewT1In(e, "erg"))?.state ?? null;
  const pay = useMemo(() => payable({ gate, listed: listed.value, entries, pub: me, height, creating }), [gate, listed.value, entries, me, height, creating]);
  return { pay, gate, listed: listed.value, pending: gate.value?.k === "own" ? gate.value.r.pendingRedemption : 0n };
}

// ─── the receivers of this key's notes ──────────────────────────────────────────────────────────

export interface PayeeRow {
  entry: JournalEntry;
  to: string;
  name: string | null;
  denom: EntryDenom;
  /** What this key signed in all. */
  total: bigint;
  /** The tracker's figures, checked over this key's own signature; null while not read. */
  view: NoteView | null;
  /** Still owed; null while not read. */
  owed: bigint | null;
}

export function usePayees(me: string, watch: readonly WatchedIssuer[], served: ReadonlySet<Denomination>, only?: string): PayeeRow[] {
  const { entries } = useMw();
  // the newest note per receiver and denomination the tracker took (an older one is inside it)
  const notes = useMemo(() => {
    const mine = entries.filter((e) => e.pub === me);
    const n = newestNotes(mine);
    return mine.filter((e) => n.has(e.id) && (!only || e.meta.to === only));
  }, [entries, me, only]);
  // the first ones only, and a token pair only while the tracker takes that token; the others show what was signed
  const asked = useMemo(() => notes.slice(0, WATCH_POLLED).flatMap((e) => { const d = entryDenom(e); return d !== UNKNOWN_DENOM && served.has(d) ? [{ id: e.id, to: String(e.meta.to), d }] : []; }), [notes, served]);
  const sources = useMemo(() => asked.map((x) => R.pair(me, x.to, x.d)), [asked, me]);
  const pairs = useResources(sources, PAIR_EVERY_MS);
  return useMemo(() => notes.map((entry): PayeeRow => {
    const i = asked.findIndex((x) => x.id === entry.id);
    const read = i >= 0 && pairs[i] ? readPair(pairs[i], me, asked[i].to, asked[i].d, net().clock.now()) : null;
    const view = read?.k === "note" && read.staleAt === null ? read.view : null;
    let total = 0n;
    try { total = BigInt(String(entry.meta.total ?? "0")); } catch { /* shown as 0, with its state */ }
    const to = String(entry.meta.to ?? "");
    return { entry, to, name: watch.find((w) => w.pk === to)?.name ?? null, denom: entryDenom(entry), total, view, owed: owedOnNote(total, view) };
  }), [notes, asked, pairs, me, watch]);
}

// ─── the lines ──────────────────────────────────────────────────────────────────────────────────

export function Who({ pk, name }: { pk: string; name: string | null }) {
  return name ? <>{name}</> : <span className="mono">{personLabel(pk)}</span>;
}

function Line({ pk, name, sub, value, warn }: { pk: string; name: string | null; sub: ReactNode; value: ReactNode; warn?: boolean }) {
  return (
    <li>
      <Link className="pw-row" to={personLink(pk)}>
        <KeySeal pk={pk} size="sm" />
        <span className="pw-row-t"><b><Who pk={pk} name={name} /></b><small className={warn ? "warn" : undefined}>{sub}</small></span>
        <span className="pw-row-v">{value}</span>
        <Icon name="right" size={16} />
      </Link>
    </li>
  );
}

/** A payer in one line: how much of what they owe can be taken now, and what stands in the way. */
export function payerSub(t: ReturnType<typeof useT>, r: PayerRow, reserves: Reserves, height: number | null): { sub: string; warn: boolean } {
  const { take, reserve } = takeFrom(r, reserves);
  const x = r.read;
  if (x.k !== "note") {
    return { warn: x.k === "failed" || x.k === "bad", sub: x.k === "reading" ? t("mw.pw.reading") : x.k === "skipped" ? t("mw.pw.row.skipped", { n: WATCH_POLLED }) : t(`mw.pw.row.${x.k}`) };
  }
  const v = x.view, a = take!;
  let warn = false;
  const parts: string[] = [];
  if (v.outstanding === 0n) parts.push(t("mw.pw.row.taken"));
  else if (a.why === "gone") { parts.push(t("mw.pw.row.gone")); warn = true; }
  else if (a.why === "short") { parts.push(t("mw.pw.row.short", { amount: amtText(reserve?.collateral ?? 0n, r.denom) })); }
  else if (a.why === "small") parts.push(t("mw.pw.row.small"));
  else if (a.amount > 0n) parts.push(a.amount === v.outstanding ? t("mw.pw.row.can") : t("mw.pw.row.canPart", { amount: amtText(a.amount, r.denom) }));
  if (v.stage !== "committed") parts.push(t("mw.pw.row.local"));
  if (reserve && v.outstanding > 0n && reserveLife(reserve.refundHeight, height).kind === "refund") { parts.unshift(t("mw.pw.row.leaving")); warn = true; }
  if (x.staleAt !== null) parts.push(t("mw.pw.staleShort", { at: clockOf(x.staleAt) }));
  return { sub: parts.join(" · "), warn };
}

/** A payer: what they still owe you, and how much of it can be taken now. */
export function PayerLine({ r, reserves }: { r: PayerRow; reserves: Reserves }) {
  const t = useT();
  const { height } = useMw();
  const { sub, warn } = payerSub(t, r, reserves, height);
  const can = takeFrom(r, reserves).take;
  return <Line pk={r.pk} name={r.name} sub={sub} warn={warn} value={r.read.k === "note" ? <Amt raw={r.read.view.outstanding} denom={r.denom} tone={can && can.amount > 0n ? "up" : undefined} /> : "—"} />;
}

/** Someone this key pays: how much in all, and how much of it is taken. */
export function PayeeLine({ r }: { r: PayeeRow }) {
  const t = useT();
  const d = r.denom === UNKNOWN_DENOM ? "erg" : r.denom;
  const state = r.entry.state === "signed" ? t("mw.note.st.signed") : null;
  const sub = state ?? (r.view === null || r.owed === null ? t("mw.pw.row.signed")
    : r.owed === 0n ? t("mw.pw.row.taken")
      : r.view.redeemed > 0n ? `${t("mw.pw.row.took", { amount: amtText(r.view.redeemed, d) })} · ${t("mw.pw.row.left", { amount: amtText(r.owed, d) })}` : t("mw.pw.row.notTaken"));
  return <Line pk={r.to} name={r.name} sub={sub} value={<Amt raw={r.view && r.view.total > r.total ? r.view.total : r.total} denom={r.denom} />} />;
}

/** The blocks left of a payer's refund, in words for a person's page; null when none runs. */
export function leavingOf(reserve: TrackedReserve | null | undefined, height: number | null): { open: boolean; h: string; days: number } | null {
  if (!reserve || height === null) return null;
  const life = reserveLife(reserve.refundHeight, height);
  return life.kind === "refund" ? { open: life.clock.open, h: int(Number(life.clock.unlockAt)), days: blocksToDays(life.clock.blocksLeft) } : null;
}

/** Whom to offer on Pay: those this key paid (newest first), then the payers followed here and the ones on the signed
 *  list, when it is here. Nothing is asked for it. */
export function usePeople(me: string, watch: readonly WatchedIssuer[], notes: readonly JournalEntry[]): Known[] {
  const list = useInboxSeen(me);
  return useMemo(() => {
    const out = new Map<string, Known>();
    const add = (pk: string) => { if (pk && pk !== me && !out.has(pk)) out.set(pk, { pk, name: watch.find((w) => w.pk === pk)?.name ?? null }); };
    for (const e of notes) add(String(e.meta.to ?? ""));
    for (const w of watch) add(w.pk);
    for (const i of list) add(i.issuer);
    return [...out.values()];
  }, [me, watch, notes, list]);
}
