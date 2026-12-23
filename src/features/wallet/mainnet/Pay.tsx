// /wallet/mainnet/pay — issue or raise a note (design §6.2 "Note (pay)"): the receiver (public key or P2PK address),
// the amount to add, the pair's current note from the tracker, checked (this key's signature, our tracker, not older than
// what the tracker took from this browser, not dated ahead) → the new cumulative total, the coverage after it (round
// 9b: no note is signed while the notes out would exceed the reserve on chain; the tracker can refuse those with a 409),
// hold to sign (0.7 s; the passphrase again once the notes signed
// since it was typed promise more than 25 % of the reserve on chain: the vault decides, vault/policy.ts), journal,
// POST /notes, and the receipt (link and QR, data in the URL fragment). Then the tracker commits it: about 5–15
// minutes until the receiver can redeem.
// A request link (#to=…&amount=…&nft=…[&name=…&memo=…]) shows who asks first (request.tsx); without a backed-up key,
// the ways on instead of the form, and the request waits in this tab while the key is set up. After paying, the last
// step is the receipt, which the receiver needs to see the payment.
// Token notes (?d=sigusd|rsada, or a request link's d=): the same flow per denomination. The note promises raw units of
// the token, is signed over the token's message, and needs this key's active reserve in that token (the tracker's rule);
// the pair's note is read for that denomination only, and nothing is ever added across denominations.
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useT } from "@/app/lang";
import { AmountInput, Callout, CopyButton, Field, Key, Switch, TextInput, int, short } from "@/ui";
import { parseKeyInput, type TrackedReserve } from "@/chain/ours";
import { TRACKER_NFT, denomDecimals, denomSymbol, parseStoredNote, tokenIdOf, type Denomination, type StoredNote } from "@/mainnet/tx";
import {
  blocksToDays, checkPreviousNote, coverage, fragmentOf, laterNoteCovers, noteDenomOf, noteEntryFields, noteTimestamp, pairJournalOf, parseRequest, parseUnits, receiptLink, reserveLife, signNote, storedIsEntry,
  unitsInput, type CheckedPrev, type NoteReceipt, type PrevNoteRule,
} from "@/mainnet/flows";
import { isPublicKeyHex, isVaultError, noteScope, type JournalEntry, type JournalMetaValue, type MainnetVault, type NoteIntent } from "@/mainnet/vault";
import { localProblem, type Problem } from "@/mainnet/net";
import { QrCode } from "../lib/qr";
import { useMw } from "./ctx";
import { R, net, ownReserveNow, useResource, useWatchList } from "./data";
import { FlowSteps, ProblemText, Steps, TimeHint, useVaultError, personLabel } from "./ui";
import { Gate } from "./gate";
import { Amt, DenomSwitch, UNKNOWN_DENOM, amtText, denomQuery, entryAmtText, entryDenom, useDenom, useDenomPhase } from "./denom";
import { ReceiptHandoff, RequestCard, RequestWelcome, useKeepRequest } from "./request";
import { clearPending, openRequest, pendingNow } from "./reqlink";
import { settleNoteAnswer } from "./notepost";
import { Chosen, KeyField, KnownList, addressOf, useShown } from "./Pick";
import { personLink, useOwnMoney, usePeople } from "./People";
import { amountOf } from "./Activity";
import { HistRow } from "./Home";

/** The receipt of a recorded note, rebuilt from its journal entry. */
export function receiptOf(e: JournalEntry): NoteReceipt | null {
  const m = e.meta;
  if (typeof m.to !== "string" || typeof m.total !== "string" || typeof m.ts !== "string" || typeof m.sig !== "string") return null;
  const denom = entryDenom(e);
  if (denom === UNKNOWN_DENOM) return null; // no receipt for a denomination the wallet does not know
  return { nft: TRACKER_NFT, issuer: e.pub, recipient: m.to, total: BigInt(m.total), timestamp: BigInt(m.ts), signature: m.sig, ...(denom === "erg" ? {} : { denom }) };
}

/** Follows a recorded note at the tracker: pending (a commit carries it) → committed. A note sent without an answer
 *  (still "signed") is followed too: once the pair shows exactly it, it was recorded. */
export function useNoteTracking(vault: MainnetVault, e: JournalEntry | null) {
  const uncertain = !!e && e.state === "signed" && e.sendAttempts > 0;
  const open = !!e && (e.state === "sent" || e.state === "mempool" || e.state === "confirmed" || uncertain);
  const to = e && typeof e.meta.to === "string" ? e.meta.to : null;
  const ed = e ? entryDenom(e) : UNKNOWN_DENOM;
  const pair = useResource(e && to && ed !== UNKNOWN_DENOM ? R.pair(e.pub, to, ed) : null, { everyMs: 120_000, enabled: open });
  useEffect(() => {
    if (!e || !open || !pair.value) return;
    let n;
    try { n = parseStoredNote(pair.value); } catch { return; }
    if (uncertain) {
      if (storedIsEntry(n, e)) void vault.journal.update(e.id, { state: "sent", error: null, meta: { status: "local_only" } });
      return;
    }
    const total = typeof e.meta.total === "string" ? BigInt(e.meta.total) : null;
    if (total === null) return;
    const committed = n.confirmation?.confirmedTotalDebt ?? null;
    if (committed !== null && committed >= total) {
      void vault.journal.update(e.id, { state: "final", meta: { status: "confirmed", height: n.confirmation?.confirmedHeight ?? null } });
    } else if (n.confirmation?.status === "pending" && e.state === "sent") {
      void vault.journal.update(e.id, { state: "mempool", meta: { status: "pending" } });
    }
  }, [vault, e, open, uncertain, pair.value]);
  return pair;
}

/** The receipt: link, QR and copy. */
export function ReceiptCard({ r }: { r: NoteReceipt }) {
  const t = useT();
  const link = receiptLink(location.origin, r);
  return (
    <div className="mw-qr-wrap">
      <div className="mw-qr"><QrCode text={link} size={180} label={t("mw.pay.receiptQr")} /></div>
      <div className="mw-form">
        <div className="label">{t("mw.pay.receiptL")}</div>
        <p className="t-small">{t("mw.pay.receiptB")}</p>
        <div className="mw-actions"><CopyButton value={link} label={t("mw.pay.copyReceipt")} /></div>
        <p className="t-small mw-dim">{t("mw.pay.receiptPrivate")}</p>
      </div>
    </div>
  );
}

/** `name`: the receiver's name from the request link this note paid (unchecked, plain text), for the receipt step. */
function NoteStatus({ e, name }: { e: JournalEntry; name: string | null }) {
  const t = useT();
  const { vault } = useMw();
  useNoteTracking(vault, e);
  const r = receiptOf(e);
  const steps = [
    { id: "signed", label: t("mw.pay.s.signed"), state: "done" as const },
    { id: "recorded", label: t("mw.pay.s.recorded"), sub: t("mw.pay.s.recordedB"), state: e.state === "signed" ? ("now" as const) : ("done" as const) },
    { id: "pending", label: t("mw.pay.s.pending"), state: e.state === "mempool" || e.state === "sent" ? ("now" as const) : e.state === "final" ? ("done" as const) : ("todo" as const) },
    { id: "committed", label: t("mw.pay.s.committed"), sub: e.state === "final" ? t("mw.pay.s.committedB") : undefined, state: e.state === "final" ? ("done" as const) : ("todo" as const) },
  ];
  if (e.state === "failed") steps.push({ id: "failed", label: t("mw.pay.s.failed"), sub: e.error ?? undefined, state: "fail" as never });
  return (
    <div className="mw-form">
      {r && e.state !== "failed" && e.state !== "signed" && <ReceiptHandoff r={r} name={name} />}
      <Steps label={t("mw.pay.statusAria")} items={steps} />
      {e.state !== "final" && e.state !== "failed" && <TimeHint k="note" />}
    </div>
  );
}

/** reserve: the tracker's view; onChain: the value of the key's own reserve read from /v1 (ownReserveNow; the
 *  passphrase rule counts this one, and so does the coverage rule); proven: whether the wallet found that reserve at
 *  all (false: onChain is 0 because it could not prove one). */
type Draft = { to: string; add: bigint; prev: CheckedPrev | null; reserve: TrackedReserve | null; onChain: bigint; proven: boolean; debt: bigint; needPass?: boolean; denom: Denomination };

/** What the note promises, as the vault checks it (vault/policy.ts): a token note names its denomination, and its
 *  total and reserve value are that token's raw units. */
const intentOf = (d: Draft): NoteIntent => ({
  recipient: d.to,
  total: (d.prev?.total ?? 0n) + d.add,
  reserveValue: d.onChain,
  prev: d.prev ? { total: d.prev.total, timestamp: d.prev.timestamp, signature: d.prev.signature } : null,
  ...(d.denom === "erg" ? {} : { denomination: d.denom }),
});

/** The journal error of a note a later one replaced (stored as plain text, like the tracker's reasons). */
const SUPERSEDED = "A later note to this receiver replaced it; this one can no longer be recorded.";
/** … when that later note (this key, maybe on another device) promises at least this total: this one is inside it. */
const INCLUDED = "A later note to this receiver already promises this total or more; this payment is included in it.";

/** The pair's stored note: parsed, or null when the pair has none; "bad" when the answer cannot be read. */
function readPair(text: string | null): StoredNote | null | "bad" {
  if (text === null) return null;
  try { return parseStoredNote(text); } catch { return "bad"; }
}
type Phase = { k: "edit" } | { k: "working" } | { k: "review"; d: Draft } | { k: "done"; id: string } | { k: "error"; problem?: Problem; text?: string; id?: string };

/** The screen starts anew for another link (a request, or a person's #k=): the card on top and the receiver below never
 *  come from two links. The denomination switch drops the fragment (denom.tsx): that is no new link. */
export function PayScreen() {
  const { hash } = useLocation();
  const link = useRef(hash);
  if (hash) link.current = hash;
  return <PayForm key={link.current} from={personOf(link.current)} />;
}

/** The person a link inside the wallet names (`#k=`, Person.tsx). It is not a payment request: nothing says that this
 *  key has a Basis wallet, so the warning about it stands as for a key typed by hand. */
export function personOf(hash: string): string {
  const k = (fragmentOf(hash).k ?? "").toLowerCase();
  return isPublicKeyHex(k) ? k : "";
}

/** What was typed or scanned as the receiver: a payment link opens as a request; a receipt or a broken link is said. */
export function readTo(text: string): { k: "request"; hash: string } | { k: "key" } | { k: "bad"; why: "receipt" | "badLink" } {
  const at = text.indexOf("#");
  if (at < 0) return /^\s*https?:/i.test(text) ? { k: "bad", why: "badLink" } : { k: "key" };
  const hash = text.slice(at).trim();
  if (fragmentOf(hash).note) return { k: "bad", why: "receipt" };
  const o = openRequest(hash);
  return o ? { k: "request", hash: o.hash } : { k: "bad", why: "badLink" };
}

function PayForm({ from }: { from: string }) {
  const t = useT();
  const { vault, state, me, entries, height } = useMw();
  const verr = useVaultError();
  const loc = useLocation();
  const nav = useNavigate();
  const req = useMemo(() => parseRequest(loc.hash), [loc.hash]);
  // the same request with the link's name and memo (plain text, unchecked), kept in this tab until paid or dropped
  const open = useMemo(() => openRequest(loc.hash), [loc.hash]);
  useKeepRequest(open);
  // a request link names its denomination (absent: ERG); otherwise the switch
  const [denomParam, setDenom] = useDenom();
  const denom: Denomination = req ? req.denom ?? "erg" : denomParam;
  const token = tokenIdOf(denom);
  const [toText, setToText] = useState(req?.to ?? from);
  const [amountText, setAmountText] = useState(req?.amount ? unitsInput(req.amount, denomDecimals(req.denom ?? "erg")) : "");
  const [pass, setPass] = useState("");
  const [phase, setPhase] = useDenomPhase<Phase>(denom, { k: "edit" }, () => setAmountText(""));
  const res = useResource(me ? R.reservesOf(me.pub) : null, { everyMs: 120_000, enabled: state.backedUp });
  const ks = useResource(me ? R.keyStatus(me.pub) : null, { everyMs: 120_000, enabled: state.backedUp });
  const key = parseKeyInput(toText, isPublicKeyHex);
  const add = parseUnits(amountText, denomDecimals(denom));
  const typed = readTo(toText);
  const toErr = typed.k === "bad" ? t(`mw.p2.pick.${typed.why}`) : toText.trim() && !key.ok ? t(`mw.pay.to.${key.reason}`) : key.ok && me && key.key === me.pub ? t("mw.pay.to.self") : null;
  // the key's reserves in this denomination only (an ERG reserve never backs a SigUSD note)
  const inDenom = res.value === null ? null : res.value.filter((r) => r.token === token);
  const reserve = (inDenom ?? [])[0] ?? null;
  // 25.11 (operator): a note can be redeemed only from a Basis wallet holding the receiver's key. A Nautilus or other
  // seed-phrase address looks the same, so unless the receiver came from a Basis payment request or already uses
  // Basis (a reserve or notes of its own at the tracker), the payer confirms it before signing. Per key, not per
  // denomination: a key that uses Basis in ERG can redeem a SigUSD note with the same wallet.
  const toPk = phase.k === "review" ? phase.d.to : key.ok ? key.key : null;
  const fromRequest = !!req && toPk === req.to;
  const toStatus = useResource(toPk ? R.keyStatus(toPk) : null, { everyMs: 300_000, enabled: state.backedUp });
  const toSeen = toStatus.value !== null && (toStatus.value.notes > 0 || toStatus.value.denominations.some((x) => x.reserve !== null || x.collateral > 0n));
  const toUsesBasis = fromRequest || toSeen;
  const [basisAck, setBasisAck] = useState(false);
  useEffect(() => setBasisAck(false), [toPk]);
  // notes_require_reserve: the tracker takes notes only from a key with exactly one active reserve under it, in the
  // note's denomination
  const noReserve = inDenom !== null && (inDenom.length !== 1 || inDenom[0].refundHeight > 0);
  const mine = useMemo(() => (me ? entries.filter((e) => e.pub === me.pub && e.kind === "note") : []), [entries, me]);
  const notes = useMemo(() => mine.filter((e) => noteDenomOf(e) === denom).slice(0, 8), [mine, denom]);
  const current = phase.k === "done" ? entries.find((e) => e.id === phase.id) ?? null : null;
  // paid: the request waiting in this tab for this receiver (and denomination) is done
  useEffect(() => {
    const p = pendingNow();
    if (current && p && current.meta.to === p.req.to && entryDenom(current) === (p.req.denom ?? "erg")) clearPending();
  }, [current]);
  // the sums beside the receipt count this payment too
  const refreshOwn = res.refresh;
  useEffect(() => { if (phase.k === "done") void refreshOwn(); }, [phase.k, refreshOwn]);
  // one action at a time, from the press itself: a second press before the next render does nothing
  const busy = useRef(false);
  const once = async (f: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    try { await f(); } catch (e) {
      // a journal or network call that threw: what was signed is in the journal and shows as an unfinished payment
      setPhase({ k: "error", text: verr(e) });
    } finally { busy.current = false; }
  };
  const top = useShown(phase.k);
  const dropRequest = () => { clearPending(); nav("/wallet/mainnet"); };

  const prevText = (rule: PrevNoteRule) => t(`mw.pay.prev.${rule}`);

  /**
   * The pair's previous note, checked against this key and this browser's journal (keys review P0-1): a note sent
   * earlier without an answer that the tracker now shows is marked recorded; one a later note replaced is closed. Null
   * prev = the pair's first note. Returns a phase to stop at instead when the answer cannot be trusted.
   */
  async function checkedPrev(to: string, stored: StoredNote | null): Promise<{ prev: CheckedPrev | null } | { stop: Phase }> {
    if (!me) return { stop: { k: "edit" } };
    let list = await vault.journal.list({ pub: me.pub, kind: "note" });
    for (const u of pairJournalOf(list, me.pub, to, denom).uncertain) {
      if (stored && storedIsEntry(stored, u)) await vault.journal.update(u.id, { state: "sent", error: null, meta: { status: "local_only" } });
    }
    list = await vault.journal.list({ pub: me.pub, kind: "note" });
    const pj = pairJournalOf(list, me.pub, to, denom);
    const c = checkPreviousNote(stored, { issuer: me.pub, recipient: to, accepted: pj.accepted, serverNowMs: net().clock.now(), denomination: denom });
    if (!c.ok) return { stop: { k: "error", text: prevText(c.rule) } };
    for (const u of pj.uncertain) {
      const f = noteEntryFields(u);
      // the tracker keeps a note only with a later timestamp than the pair's: this one can never be recorded now
      if (f && c.prev && c.prev.timestamp >= f.timestamp) await vault.journal.update(u.id, { state: "failed", error: laterNoteCovers(c.prev, f) ? INCLUDED : SUPERSEDED });
      else return { stop: { k: "error", text: t("mw.pay.uncertain"), id: u.id } };
    }
    return { prev: c.prev };
  }

  async function review() {
    if (!me || !key.ok || add === null || key.key === me.pub) return;
    setPhase({ k: "working" });
    const p = await net().pairNote(me.pub, key.key, { priority: "user", denom });
    if (!p.ok) return setPhase({ k: "error", problem: p.problem });
    const stored = readPair(p.value);
    if (stored === "bad") return setPhase({ k: "error", problem: localProblem("shape") });
    const cp = await checkedPrev(key.key, stored);
    if ("stop" in cp) return setPhase(cp.stop);
    const prev = cp.prev;
    const rs = await net().reservesOf(me.pub, { priority: "user" });
    if (!rs.ok) return setPhase({ k: "error", problem: rs.problem });
    const r = rs.value.filter((x) => x.token === token)[0] ?? null;
    // the passphrase rule counts the value of this key's own reserve on chain (wallet-t3): the box that holds the NFT
    // the wallet trusts (ownReserveNow, an exact lookup), never the tracker's figure nor the listing at the key, which
    // anyone can flood or plant into. No reserve it can prove counts as 0: the passphrase every time. A token
    // reserve counts its tokens (tokens(1) of that box, which ownReserve read as a reserve of exactly this token).
    const own = await ownReserveNow(me.pub, entries, denom);
    if (!own.ok) return setPhase({ k: "error", problem: own.problem });
    const onChain = !own.value.ok ? 0n : token === null ? own.value.box.box.value : own.value.box.box.tokens[1]?.tokenId === token ? own.value.box.box.tokens[1].amount : 0n;
    const ksDebt = ks.value?.denominations.find((x) => x.id === denom)?.debt ?? 0n;
    const debt = r && r.debt > ksDebt ? r.debt : ksDebt;
    setPhase({ k: "review", d: { to: key.key, add, prev, reserve: r, onChain, proven: own.value.ok, debt, denom } });
  }

  async function signAndPost(d: Draft, retry = 0): Promise<void> {
    if (!me) return;
    setPhase({ k: "working" });
    const total = (d.prev?.total ?? 0n) + d.add;
    const intent = intentOf(d);
    let entry: JournalEntry;
    let ts: bigint;
    try {
      const cand = Number(noteTimestamp(d.prev?.timestamp ?? null, net().clock.now()));
      ts = BigInt(await vault.journal.claimTimestamp(noteScope(me.pub, d.to), cand));
      entry = await vault.signToJournal("note", (sk): { txId: null; signedRaw: string; inputs: string[]; meta: Record<string, JournalMetaValue> } => {
        if (d.denom !== "erg") {
          const s = signNote(sk, { issuer: me.pub, recipient: d.to, total, timestamp: ts, denomination: d.denom });
          return { txId: null, signedRaw: s.body, inputs: [], meta: { to: d.to, total: total.toString(), added: d.add.toString(), ts: ts.toString(), sig: s.signature, status: "draft", denom: d.denom } };
        }
        const s = signNote(sk, { issuer: me.pub, recipient: d.to, total, timestamp: ts });
        return { txId: null, signedRaw: s.body, inputs: [], meta: { to: d.to, total: total.toString(), added: d.add.toString(), ts: ts.toString(), sig: s.signature, status: "draft" } };
      }, pass ? { note: intent, passphrase: pass } : { note: intent });
    } catch (e) {
      // the vault counts every note since the passphrase was typed: back to the review, with the field
      if (isVaultError(e, "passphrase-required")) return setPhase({ k: "review", d: { ...d, needPass: true } });
      return setPhase({ k: "error", text: isVaultError(e, "wrong-passphrase") ? t("mw.pay.passWrong") : verr(e) });
    }
    await vault.journal.markSending(entry.id);
    const r = await net().postNote(entry.signedRaw, { priority: "user" });
    if (r.ok) {
      await vault.journal.update(entry.id, { state: "sent", meta: { status: "local_only" } });
      setPass("");
      return setPhase({ k: "done", id: entry.id });
    }
    const pr = r.problem;
    // a POST that may have arrived: the pair route tells (the same total, timestamp and signature = it is ours)
    if (pr.kind === "timeout" || pr.kind === "network" || pr.kind === "past-ts") {
      const chk = await net().pairNote(me.pub, d.to, { priority: "user", denom: d.denom });
      const n = chk.ok ? readPair(chk.value) : "bad";
      if (n !== "bad" && n !== null && storedIsEntry(n, entry)) {
        await vault.journal.update(entry.id, { state: "sent", error: null, meta: { status: "local_only" } });
        return setPhase({ k: "done", id: entry.id });
      }
      if (n !== "bad" && pr.kind === "past-ts" && retry === 0) {
        // the pair moved on: sign again on top of its newest note, checked exactly as on review
        await vault.journal.update(entry.id, { state: "failed", error: pr.reason || "Past timestamp" });
        const cp = await checkedPrev(d.to, n);
        if ("stop" in cp) return setPhase(cp.stop);
        if ((cp.prev?.total ?? 0n) !== (d.prev?.total ?? 0n)) return setPhase({ k: "error", text: t("mw.pay.changedMeanwhile") });
        return signAndPost({ ...d, prev: cp.prev }, 1);
      }
    }
    if (pr.kind === "stale-first" && retry === 0) {
      // round 9: the tracker takes a pair's first note only when it was signed recently by its clock. This wallet signs
      // by the tracker's clock (the Date of its answers), so this means that reading went wrong: read it again, sign
      // once more with it
      await vault.journal.update(entry.id, { state: "failed", error: pr.reason || "Stale first note" });
      net().clock.reset();
      await net().trackerState({ priority: "user" });
      return signAndPost(d, 1);
    }
    if (pr.kind === "future-ts" && retry === 0) {
      await vault.journal.update(entry.id, { state: "failed", error: pr.reason || "Future timestamp" });
      // take the refused claim back (as builds do), down to the pair's newest known note, so the next one follows the
      // tracker's clock again instead of staying ahead of it
      const known = (await vault.journal.list({ pub: me.pub, kind: "note" })).filter((x) => x.id !== entry.id).map(noteEntryFields)
        .filter((f): f is NonNullable<typeof f> => f !== null && f.to === d.to && f.denom === d.denom).map((f) => Number(f.timestamp));
      await vault.journal.rewindTimestamp(noteScope(me.pub, d.to), Number(ts), Math.max(Number(d.prev?.timestamp ?? 0n), ...known));
      net().clock.reset();
      await net().trackerState({ priority: "user" });
      await net().pendingTx({ priority: "user" });
      return signAndPost(d, 1);
    }
    // a definite refusal closes the note (round 9b, MUST-1); no clear answer keeps it, to be sent again
    await settleNoteAnswer(vault.journal, entry, pr, { earlier: false, pair: async () => "bad" });
    setPhase({ k: "error", problem: pr, id: entry.id });
  }

  /** The same recorded note again: first the pair route (it may be there already, or replaced by a later one). */
  async function postAgain(id: string) {
    const e = await vault.journal.get(id);
    const f = e ? noteEntryFields(e) : null;
    if (!me || !e || !f || e.state !== "signed") return;
    setPhase({ k: "working" });
    const fd = entryDenom(e);
    if (fd === UNKNOWN_DENOM) return setPhase({ k: "error", text: t("mw.dn.unknownAmt"), id: e.id });
    const chk = await net().pairNote(me.pub, f.to, { priority: "user", denom: fd });
    if (!chk.ok) return setPhase({ k: "error", problem: chk.problem, id: e.id });
    const n = readPair(chk.value);
    if (n === "bad") return setPhase({ k: "error", problem: localProblem("shape"), id: e.id });
    if (n !== null && storedIsEntry(n, e)) {
      await vault.journal.update(e.id, { state: "sent", error: null, meta: { status: "local_only" } });
      return setPhase({ k: "done", id: e.id });
    }
    const list = (await vault.journal.list({ pub: me.pub, kind: "note" })).filter((x) => x.id !== e.id);
    const c = checkPreviousNote(n, { issuer: me.pub, recipient: f.to, accepted: pairJournalOf(list, me.pub, f.to, fd).accepted, serverNowMs: net().clock.now(), denomination: fd });
    if (!c.ok) return setPhase({ k: "error", text: prevText(c.rule) });
    if (c.prev && c.prev.timestamp >= f.timestamp) {
      const included = laterNoteCovers(c.prev, f);
      await vault.journal.update(e.id, { state: "failed", error: included ? INCLUDED : SUPERSEDED });
      return setPhase({ k: "error", text: t(included ? "mw.pay.included" : "mw.pay.superseded") });
    }
    await vault.journal.markSending(e.id);
    const r = await net().postNote(e.signedRaw, { priority: "user" });
    // round 9b (MUST-1): a definite refusal closes it, unless the pair shows that an earlier attempt got there; the next
    // payment to this receiver then signs a new note instead of stopping at this one
    const settled = await settleNoteAnswer(vault.journal, e, r.ok ? null : r.problem, {
      earlier: e.sendAttempts > 0,
      pair: async () => {
        const again = await net().pairNote(me.pub, f.to, { priority: "user", denom: fd });
        return again.ok ? readPair(again.value) : "bad";
      },
    });
    if (settled === "sent") return setPhase({ k: "done", id: e.id });
    setPhase({ k: "error", problem: r.ok ? localProblem("shape") : r.problem, id: e.id });
  }

  const d = phase.k === "review" ? phase.d : null;
  const total = d ? (d.prev?.total ?? 0n) + d.add : null;
  const debtAfter = d ? d.debt + d.add : null;
  const cov = d && debtAfter !== null ? coverage(d.onChain, debtAfter) : null;
  // round 9b: the tracker can refuse a note that raises the debt above the reserve (server.notes_require_full_collateral,
  // 409), and no route says whether that is on. The wallet's rule is simpler and never looser: no note is signed while
  // the notes out after it would exceed the reserve on chain. The figures are the review's: the reserve this key's
  // wallet proves on chain, the tracker's debt plus this payment.
  const over = d !== null && debtAfter !== null && debtAfter > d.onChain;
  let askPass = false;
  if (d) {
    try { askPass = d.needPass === true || vault.notePolicy(intentOf(d)).passphrase; } catch { askPass = true; }
  }
  // what the wallet knows about this key's money (Home's own figure); the review reads it all again
  const own = useOwnMoney(me?.pub ?? "", state.backedUp);
  const can = denom === "erg" && own.pay.k === "amount" && own.pay.staleAt === null ? own.pay.value : null;
  const refundLine = (h: number) => {
    const life = reserveLife(h, height);
    if (life.kind !== "refund") return null;
    return life.clock.open ? t("mw.pw.pay.refundOpen") : t("mw.pw.pay.refund", { h: int(Number(life.clock.unlockAt)), days: height === null ? "—" : blocksToDays(life.clock.blocksLeft) });
  };
  const [watch] = useWatchList(me?.pub ?? null);
  const people = usePeople(me?.pub ?? "", watch, mine);
  const nameOf = (pk: string) => watch.find((w) => w.pk === pk)?.name ?? null;
  const onTo = (s: string) => {
    const x = readTo(s);
    if (x.k === "request") nav(`/wallet/mainnet/pay${x.hash}`); else setToText(s);
  };
  const failedEntry = phase.k === "error" && phase.id ? entries.find((e) => e.id === phase.id) ?? null : null;

  // a request link without a backed-up key here: who asks and the ways on, instead of "no key"
  if (open && !((state.status === "locked" || state.status === "unlocked") && state.backedUp)) return <RequestWelcome o={open} state={state} />;
  const paidName = open && current && current.meta.to === open.req.to ? open.labels.name : null;
  // signed, and no answer yet (a reload, a lost answer): shown first, with the way to send the very same bytes again
  const unanswered = phase.k === "working" || phase.k === "review" ? [] : mine.filter((e) => e.state === "signed" && e.id !== failedEntry?.id);

  return (
    <Gate vault={vault} state={state}>
      <div className="pw-flow">
        <div className="pw-flow-m" ref={top}>
          <header className="pw-head">
            <h1>{t("mw.pay.h")}</h1>
            {phase.k === "edit" && !open && <p>{t("mw.pay.lede")}</p>}
            {!req && (phase.k === "edit" || phase.k === "error") && <DenomSwitch value={denom} onChange={(x) => { setDenom(x); setPhase({ k: "edit" }); setAmountText(""); }} />}
            {/* an error after signing keeps the trail at the last step: the note exists, it was not sent */}
            <FlowSteps at={phase.k === "done" || failedEntry ? 2 : phase.k === "review" ? 1 : 0} notSent={failedEntry?.state === "signed"} />
          </header>
          <Gate vault={vault} state={state} unlocked why={t("mw.pay.unlockWhy")}>
            {unanswered.map((e) => <Unanswered key={e.id} e={e} name={nameOf(String(e.meta.to ?? ""))} onSend={() => void once(() => postAgain(e.id))} />)}
          </Gate>
          {open && phase.k !== "done" && <RequestCard o={open} onDrop={dropRequest} compact />}
          {noReserve && (
            <Callout tone="alarm" title={denom === "erg" ? t("mw.pay.noReserveT") : t("mw.dn.payNoReserveT", { sym: denomSymbol(denom) })}>
              <p>{denom === "erg" ? t("mw.pay.noReserveB") : t("mw.dn.payNoReserveB", { sym: denomSymbol(denom) })}</p>
              {inDenom!.length > 1 && <p>{t("mw.pw.pay.several", { n: inDenom!.length })}</p>}
              {inDenom!.length === 1 && <p>{refundLine(inDenom![0].refundHeight)}</p>}
              <Key to={`/wallet/mainnet/reserve${denomQuery(denom)}`} icon="coin">{t(inDenom!.length ? "mw.pw.open" : "mw.pay.toReserve")}</Key>
            </Callout>
          )}
          <Gate vault={vault} state={state} unlocked why={t("mw.pay.unlockWhy")}>
            {phase.k === "done" && current ? (
              <section className="pw-sum" data-shown="">
                <h2>{t("mw.p2.pay.doneT")}</h2>
                <div className="pw-big"><Amt raw={amountOf(current)} denom={entryDenom(current)} /></div>
                <p>{t("mw.p2.pay.doneB", { amount: entryAmtText(t, amountOf(current), entryDenom(current)), who: paidName ?? nameOf(String(current.meta.to)) ?? short(addressOf(String(current.meta.to)), 6, 4) })}</p>
                <NoteStatus e={current} name={paidName ?? nameOf(String(current.meta.to))} />
                <div className="pw-two">
                  <Key onClick={() => { setPhase({ k: "edit" }); setAmountText(""); }}>{t("mw.pay.another")}</Key>
                  <Key to={personLink(String(current.meta.to))}>{t("mw.p2.pay.toPerson")}</Key>
                </div>
              </section>
            ) : d ? (
              /* everything here is read from the draft `d`, the object signAndPost signs, never from the fields */
              <section className="pw-sum pw-check" data-shown="">
                <h2>{t("mw.p2.pay.reviewT")}</h2>
                <p>{t("mw.p2.pay.you")}</p>
                <div className="pw-big"><Amt raw={d.add} denom={d.denom} /></div>
                <Chosen pk={d.to} name={nameOf(d.to)} />
                {open && d.to === open.req.to && open.req.amount !== null && open.req.amount !== d.add && (
                  <Callout tone="info">{t("mw.p2.pay.linkSum", { asked: amtText(open.req.amount, open.req.denom ?? "erg"), amount: amtText(d.add, d.denom) })}</Callout>
                )}
                <dl className="pw-lines">
                  <div><dt>{t("mw.pay.rowPrev")}<small>{d.prev ? t("mw.pay.prevChecked") : t("mw.pay.prevNone")}</small></dt><dd><Amt raw={d.prev?.total ?? 0n} denom={d.denom} /></dd></div>
                  <div><dt>{t("mw.pay.rowTotal")}</dt><dd><Amt raw={total!} denom={d.denom} /></dd></div>
                  <div><dt>{t("mw.p2.pay.fee")}<small>{t("mw.p2.pay.feeB")}</small></dt><dd>{t("mw.p2.pay.feeFree")}</dd></div>
                  {!over && <div><dt>{t("mw.p2.pay.after")}</dt><dd><Amt raw={d.onChain - debtAfter!} denom={d.denom} /></dd></div>}
                </dl>
                {d.denom !== "erg" && <Callout tone="info">{t("mw.dn.payNote", { sym: denomSymbol(d.denom) })}</Callout>}
                <details className="pw-small">
                  <summary>{t("mw.p3.details")}</summary>
                  <p className="pw-help">{t("mw.pay.cumulative")}</p>
                  {d.onChain > 0n && <p className="pw-help">{t("mw.pay.cov", { reserve: amtText(d.onChain, d.denom), debt: amtText(debtAfter!, d.denom), pct: cov !== null ? int(Math.floor(cov)) : "—" })}</p>}
                </details>
                {over ? (
                  <Callout tone="alarm" title={t("mw.pay.overT")}>
                    <p>{d.proven
                      ? t("mw.pay.overB", { debt: amtText(debtAfter!, d.denom), reserve: amtText(d.onChain, d.denom), short: amtText(debtAfter! - d.onChain, d.denom) })
                      : t("mw.pay.overUnproven", { debt: amtText(debtAfter!, d.denom) })}</p>
                    {d.reserve && d.reserve.pendingRedemption > 0n && <p>{t("mw.pay.overSettling")}</p>}
                    <div className="mw-actions">
                      <Key size="sm" icon="coin" to={`/wallet/mainnet/${d.proven ? "topup" : "reserve"}${denomQuery(d.denom)}`}>{d.proven ? t("mw.res.topUp") : t("mw.nav.reserve")}</Key>
                    </div>
                  </Callout>
                ) : (
                  <>
                    <Callout tone="policy">{t("mw.warn.notes")}</Callout>
                    {!toUsesBasis && (
                      <Callout tone="alarm" title={t("mw.pay.basisT")}>
                        <p>{t("mw.pay.basisB")}</p>
                        <Switch checked={basisAck} onChange={setBasisAck} label={t("mw.pay.basisAck")} />
                      </Callout>
                    )}
                    {toSeen && <p className="pw-help">{t("mw.p2.pay.seen")}</p>}
                    {fromRequest && !toSeen && <Callout tone="calm">{t("mw.p2.pay.fromLink")}</Callout>}
                    {askPass && (
                      <Field label={t("mw.pay.passAgain")} help={t("mw.pay.passWhy")}>
                        <TextInput type="password" autoComplete="current-password" value={pass} onChange={setPass} />
                      </Field>
                    )}
                    <Key variant="primary" size="lg" hold="sign" block disabled={(askPass && !pass) || (!toUsesBasis && !basisAck)} onAct={() => void once(() => signAndPost(d))}>{t("mw.pay.hold", { amount: amtText(d.add, d.denom) })}</Key>
                  </>
                )}
                <Key variant="quiet" onClick={() => setPhase({ k: "edit" })}>{t("mw.cancel")}</Key>
              </section>
            ) : (
              <div className="pw-steps">
                <section>
                  <h2>{t("mw.p2.pay.who")}</h2>
                  {key.ok && !toErr ? (
                    <Chosen pk={key.key} name={(fromRequest ? open?.labels.name : null) ?? nameOf(key.key)} onChange={phase.k === "working" ? undefined : () => setToText("")}>
                      {!toUsesBasis && <small className="warn">{t(toStatus.at === null && !toStatus.problem ? "mw.p2.pay.strangerWait" : toStatus.value === null && toStatus.problem && toStatus.problem.kind !== "not-found" ? "mw.p2.pay.strangerFail" : "mw.p2.pay.stranger")}</small>}
                    </Chosen>
                  ) : (
                    <>
                      {!toText.trim() && <KnownList people={people} onPick={setToText} label={t("mw.p2.pay.who")} />}
                      <KeyField text={toText} onText={onTo} label={t("mw.p2.pick.link")} help={t("mw.p2.pick.linkHelp")} error={toErr ?? undefined} scan />
                    </>
                  )}
                </section>
                <section>
                  <h2>{t("mw.p2.pay.much")}</h2>
                  <Field label={denom === "erg" ? t("mw.pay.amount") : t("mw.dn.payAmount", { sym: denomSymbol(denom) })} help={denom === "erg" ? t("mw.pay.amountHelp") : t("mw.dn.payAmountHelp", { sym: denomSymbol(denom) })}
                    error={amountText && add === null ? (denom === "erg" ? t("mw.amount.bad") : t("mw.dn.amountBad", { sym: denomSymbol(denom) })) : undefined}>
                    <AmountInput plus value={amountText} onChange={setAmountText} unit={denomSymbol(denom)} />
                  </Field>
                  {can !== null && <p className={add !== null && add > can ? "pw-help warn" : "pw-help"}>{t(add !== null && add > can ? "mw.p2.pay.more" : "mw.p2.pay.can", { amount: amtText(can, denom) })}</p>}
                </section>
                <TimeHint k="note" />
                {phase.k === "error" && (
                  <div data-shown="">
                  <Callout tone="alarm" title={t("mw.pay.stopT")}>
                    {phase.problem ? <ProblemText p={phase.problem} what="note" /> : phase.text}
                    {/* refused for good (round 9b): this note is closed; a new review signs a new one */}
                    {failedEntry && failedEntry.state === "failed" && phase.problem && <p className="t-small">{t("mw.pay.signNew")}</p>}
                    {phase.problem?.kind === "note-cover" && (
                      <div className="mw-actions"><Key size="sm" icon="coin" to={`/wallet/mainnet/topup${denomQuery(denom)}`}>{t("mw.res.topUp")}</Key></div>
                    )}
                    {failedEntry && failedEntry.state === "signed" && (
                      <div className="mw-actions"><Key size="sm" onClick={() => void once(() => postAgain(failedEntry.id))}>{t("mw.pay.sendAgain")}</Key></div>
                    )}
                  </Callout>
                  </div>
                )}
                <Key variant="primary" size="lg" block disabled={phase.k === "working" || !key.ok || add === null || !!toErr || noReserve} onClick={() => void once(review)}>
                  {phase.k === "working" ? t("mw.pay.working") : t("mw.p2.pay.check")}
                </Key>
              </div>
            )}
          </Gate>
        </div>
        <aside className="pw-flow-s">
          {reserve && (
            <section className={phase.k === "review" || phase.k === "done" ? "pw-wide" : undefined}>
              <h2>{t("mw.pay.reserveT")}</h2>
              <dl className="pw-lines">
                <div><dt>{t("mw.res.collateral")}</dt><dd><Amt raw={reserve.collateral} denom={denom} /></dd></div>
                <div><dt>{t("mw.res.debt")}</dt><dd><Amt raw={reserve.debt} denom={denom} /></dd></div>
              </dl>
            </section>
          )}
          {notes.length > 0 && (
            <section>
              <h2>{t("mw.pay.yoursT")}</h2>
              <ul className="mw-hrows">{notes.slice(0, 5).map((e) => <HistRow key={e.id} e={e} />)}</ul>
            </section>
          )}
          <details className="pw-small">
            <summary>{t("mw.pay.howT")}</summary>
            <ul className="mw-facts">
              <li>{t("mw.warn.notes")}</li>
              <li>{t("mw.pay.how2")}</li>
              <li>{t("mw.pay.how3")}</li>
              <li>{token ? t("mw.dn.payHow4", { sym: denomSymbol(denom) }) : t("mw.pay.how4")}</li>
              <li>{t("mw.honest.b")}</li>
            </ul>
          </details>
        </aside>
      </div>
    </Gate>
  );
}

/** A payment signed in this browser that has no answer yet. The pair is watched meanwhile: once the tracker shows
 *  exactly it, it is marked recorded and this line goes. Sending it again sends the same bytes (postAgain). */
function Unanswered({ e, name, onSend }: { e: JournalEntry; name: string | null; onSend: () => void }) {
  const t = useT();
  const { vault } = useMw();
  useNoteTracking(vault, e);
  const never = e.sendAttempts === 0;
  return (
    <Callout tone="policy" title={t("mw.p2.pay.openT")}>
      <p><b><Amt raw={amountOf(e)} denom={entryDenom(e)} /></b> · {name ?? <span className="mono">{personLabel(String(e.meta.to ?? ""))}</span>}</p>
      <p>{t(never ? "mw.p2.pay.openNew" : "mw.p2.pay.openB")}</p>
      <div className="mw-actions">
        <Key onClick={onSend}>{t(never ? "mw.p2.pay.sendIt" : "mw.p2.pay.resend")}</Key>
        {never && <Key variant="quiet" onClick={() => void vault.journal.abandon(e.id)}>{t("mw.track.discard")}</Key>}
      </div>
    </Callout>
  );
}

export { short };
