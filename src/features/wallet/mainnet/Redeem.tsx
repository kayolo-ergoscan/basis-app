// /wallet/mainnet/redeem — a redemption (design §3.2): the note (committed, covers the amount, the issuer's signature
// checked) → no commit pending at the tracker → the signed build request → the tracker's build, kept as raw text →
// both boxes re-read from /v1 → L1 (every byte the receiver depends on) → L2 (the reserve contract, run in this
// browser) → review → hold to sign → the proof spliced into the tracker's own text → journal → submit → the chain
// (depth 2) → the tracker counts it (C8). Payout = amount − miner fee. Nothing is signed before L1 and L2 pass. Once
// signed, a redemption is only ever closed by a definite answer or by the chain (flows.submitVerdict, money P1-2).
// Token notes (#issuer=…&d=sigusd, or the switch): the tracker's fee boxes pay the miner fee and the recipient's
// 0.001 ERG box, and the receiver gets the tokens in full; every input box is read from /v1 (the reserve and each fee
// box), L1 checks the token layout byte for byte (checkToken), L2 runs the token contract. The receiver needs no ERG.
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useT } from "@/app/lang";
import { AmountInput, Callout, Field, Key, Tag } from "@/ui";
import {
  JsonSyntaxError, ShapeError, TOKEN_RECIPIENT_BOX_NANOERG, TrackerRefusal, checkNoteForRedemption, checkRedemption, checkRedemptionContract, denomDecimals, denomOfSlug, denomSymbol,
  TRACKER_NFT, loadContractAvl, parseBuildResponse, parseStoredNote, parseSubmitResponse, redemptionSubmitBody, signRedemption, signedBuildRequest, tokenIdOf,
  type CheckedRedemption, type ChainBoxes, type Denomination, type ErgoBox, type L2Result, type RedemptionExpectation,
} from "@/mainnet/tx";
import { REDEEM_FEE, REDEEM_MIN, ergRedeemMax, fragmentOf, noteView, parseUnits, payoutOf, redeemPrefill, redemptionInputIds, submitBodyOf, submitVerdict, tokenRedeemMax, unitsInput, type NoteView, type SubmitVerdict } from "@/mainnet/flows";
import { buildScope, isPublicKeyHex, isVaultError, type JournalEntry, type MainnetVault } from "@/mainnet/vault";
import { localProblem, type Problem } from "@/mainnet/net";
import { ContractXray } from "@/viz";
import { useMw } from "./ctx";
import { R, net, reserveRootOf, useResource } from "./data";
import { parseKeyInput } from "@/chain/ours";
import { Chosen, KeyField, KnownList, addressOf, useShown, type Known } from "./Pick";
import { payerSub, takeFrom, usePayers } from "./People";
import { HistRow } from "./Home";
import type { PayerRow } from "./people";
import { EntryProgress } from "./send";
import { ChainLink, CopyReport, Erg, FlowSteps, ProblemText, Steps, TimeHint, TxReview, ergText, useVaultError, type StepItem } from "./ui";
import { Gate } from "./gate";
import { Amt, DenomSwitch, UNKNOWN_DENOM, amtText, entryAmtText, entryDenom, useDenom } from "./denom";

/** The most inputs a token redemption's build may spend (the reserve and the tracker's fee boxes): each is read from /v1. */
const TOKEN_REDEEM_MAX_INPUTS = 20;
/** The smallest token redemption: one raw unit (the tracker pays the fee, nothing comes out of the payout). */
const TOKEN_REDEEM_MIN = 1n;

type Stage = "note" | "commit" | "request" | "build" | "chain" | "l1" | "l2";
const STAGES: Stage[] = ["note", "commit", "request", "build", "chain", "l1", "l2"];

type Phase =
  | { k: "idle" }
  | { k: "working"; at: Stage }
  | { k: "commit-pending"; tx: string | null }
  | { k: "waiting-chain"; txId: string | null }
  | { k: "stop"; at: Stage; problem?: Problem; text?: string; rule?: string; report?: string; l2?: L2Result; atSigning?: boolean }
  | { k: "review"; l1: CheckedRedemption; chain: ChainBoxes; l2: L2Result; tip: number; build: string }
  | { k: "sending" }
  | { k: "sent"; id: string; warn?: string; first?: Submitted };

/** The journal note of a redemption whose build an earlier attempt most likely used (plain text, like the reasons). */
const IN_DOUBT = "The build was already used, most likely by an earlier attempt of this redemption: following its transaction on chain.";

/** One submit and what its answer means. */
export interface Submitted { problem: Problem | null; verdict: SubmitVerdict; warn?: string }

/** The submit body of a recorded redemption: the exact stored texts and the four plain fields. */
export function submitOfEntry(e: JournalEntry): string | null {
  const m = e.meta;
  if (!e.unsignedRaw || typeof m.issuer !== "string" || typeof m.amount !== "string" || typeof m.newRedeemed !== "string") return null;
  return submitBodyOf({ signedRaw: e.signedRaw, unsignedRaw: e.unsignedRaw, issuer: m.issuer, recipient: e.pub, amount: BigInt(m.amount), newRedeemed: BigInt(m.newRedeemed) });
}

/**
 * POST /redemption/submit with the recorded body (markSending first), and what the answer means: sent, in doubt and
 * failed move a still "signed" entry; "unknown" keeps it signed (the watcher follows it, "Submit again" stays).
 */
export async function submitEntry(vault: MainnetVault, e: JournalEntry): Promise<Submitted> {
  const body = submitOfEntry(e);
  if (!body) return { problem: localProblem("shape", "this journal entry cannot be submitted again"), verdict: "unknown" };
  const marked = await vault.journal.markSending(e.id);
  const prior = marked.sendAttempts - 1;
  const r = await net().submit(body);
  let warn: string | undefined;
  if (r.ok) { try { if (parseSubmitResponse(r.value).txId !== e.txId) warn = "id"; } catch { warn = "shape"; } }
  const problem = r.ok ? null : r.problem;
  const verdict = submitVerdict(problem, prior);
  // the watcher may have seen it meanwhile: only a still "signed" entry changes state here
  const cur = (await vault.journal.get(e.id)) ?? marked;
  const error = verdict === "in-doubt" ? IN_DOUBT : problem ? problem.reason || problem.kind : null;
  if (cur.state === "signed" && verdict === "failed") await vault.journal.update(e.id, { state: "failed", error });
  else if (cur.state === "signed" && verdict !== "unknown") await vault.journal.update(e.id, { state: "sent", error });
  else await vault.journal.update(e.id, { error });
  return { problem, verdict, warn };
}

function RedeemProgress({ e, first }: { e: JournalEntry; first?: Submitted }) {
  const t = useT();
  const { vault, height } = useMw();
  const [last, setLast] = useState<Submitted | null>(first ?? null);
  const [busy, setBusy] = useState(false);
  const issuer = typeof e.meta.issuer === "string" ? e.meta.issuer : null;
  const want = typeof e.meta.newRedeemed === "string" ? BigInt(e.meta.newRedeemed) : null;
  const ed = entryDenom(e);
  const pair = useResource(issuer && ed !== UNKNOWN_DENOM ? R.pair(issuer, e.pub, ed) : null, { everyMs: 60_000, enabled: e.state === "final" });
  let synced = false;
  if (pair.value && want !== null) { try { synced = parseStoredNote(pair.value).amountRedeemed >= want; } catch { /* not yet */ } }
  const extra: StepItem[] = [{ id: "synced", label: t("mw.red.synced"), sub: e.state === "final" && !synced ? t("mw.red.syncedWait") : undefined, state: synced ? "done" : e.state === "final" ? "now" : "todo" }];
  const again = async () => {
    setBusy(true);
    try { setLast(await submitEntry(vault, e)); } finally { setBusy(false); }
  };
  return (
    <div className="mw-form">
      <EntryProgress vault={vault} entry={e} tip={height} extra={extra} timeKey="redeem" />
      {e.state === "signed" && (
        <div className="mw-actions">
          <Key onClick={() => void again()} disabled={busy}>{e.sendAttempts === 0 ? t("mw.red.submitNow") : t("mw.red.submitAgain")}</Key>
          {e.sendAttempts === 0 && <Key variant="quiet" onClick={() => void vault.journal.abandon(e.id)}>{t("mw.track.discard")}</Key>}
        </div>
      )}
      {last && (last.problem || last.verdict !== "sent") && (
        <Callout tone={last.verdict === "failed" ? "alarm" : "calm"}>
          {last.verdict !== "sent" && <span className="mw-problem">{t(`mw.red.v.${last.verdict}`)}</span>}
          {last.verdict !== "sent" && last.problem && " "}
          {last.problem && <ProblemText p={last.problem} what="submit" reasonOnly={last.verdict === "in-doubt"} />}
        </Callout>
      )}
    </div>
  );
}

/** A link that names another payer (or denomination) starts the screen anew; what is signed goes on in the journal. */
export function RedeemScreen() {
  const { hash } = useLocation();
  return <RedeemForm key={hash} />;
}

function RedeemForm() {
  const t = useT();
  const { vault, state, me, height, entries } = useMw();
  const verr = useVaultError();
  const loc = useLocation();
  const fromHash = useMemo(() => (fragmentOf(loc.hash).issuer ?? "").toLowerCase(), [loc.hash]);
  // the denomination: a link's #…&d= first, else ?d= (the switch keeps it in this screen's state: the fragment stays)
  const [queryDenom] = useDenom();
  const [denom, setDenom] = useState<Denomination>(() => denomOfSlug(fragmentOf(loc.hash).d) ?? queryDenom);
  const tok = denom !== "erg";
  const minAmount = tok ? TOKEN_REDEEM_MIN : REDEEM_MIN;
  // whom to take from: the link's payer, else the only one there is; with several the person chooses
  const payers = usePayers(me?.pub ?? "");
  const rows = useMemo(() => payers.rows.filter((r) => r.denom === denom), [payers.rows, denom]);
  const [issuer, setIssuer] = useState<string>(isPublicKeyHex(fromHash) ? fromHash : "");
  const [keyText, setKeyText] = useState("");
  const chosen = useRef(false);
  const only = rows.length === 1 && payers.inbox.state.k !== "reading" ? rows[0].pk : "";
  useEffect(() => { if (!issuer && only && !chosen.current) setIssuer(only); }, [issuer, only]);
  const pair = useResource(me && issuer ? R.pair(issuer, me.pub, denom) : null, { everyMs: 120_000, enabled: !!issuer });
  const [amountText, setAmountText] = useState("");
  const [phase, setPhase] = useState<Phase>({ k: "idle" });
  const [showXray, setShowXray] = useState(false);

  let view: NoteView | null = null;
  if (pair.value && me) { try { const n = parseStoredNote(pair.value); if (n.recipient === me.pub && n.issuer === issuer) view = noteView(n); } catch { view = null; } }
  // a token reserve keeps at least one raw unit (review LOW-3): the most now is min(redeemable, the issuer's tokens − 1),
  // from the tracker's listing of the issuer's reserve in this token (the build check reads the box itself)
  // an ERG reserve keeps one box (0.001 ERG) in its output (round 9, BA-06.3): «All» and the prefill stop there once
  // the listing is read; without it the note's figure stands (an ERG redemption never waits for the listing)
  const issuerRes = useResource(issuer ? R.reservesOf(issuer) : null, { everyMs: 120_000, enabled: !!issuer });
  const listed = (issuerRes.value ?? []).find((r) => r.owner === issuer && r.token === tokenIdOf(denom) && r.nft === TRACKER_NFT) ?? null;
  // a token's cap needs the issuer's collateral: while the listing is not loaded (or failed, or lacks the reserve)
  // there is no "All" and no prefill (second review LOW-3); a typed amount is still checked against the reserve box
  const capKnown = !tok || listed !== null;
  const cap = view && capKnown ? (listed ? (tok ? tokenRedeemMax : ergRedeemMax)(view.redeemableNow, listed.collateral, listed.pendingRedemption) : { max: view.redeemableNow, keptOne: false }) : null;
  const maxNow = cap ? cap.max : view?.redeemableNow ?? 0n;
  // the amount last filled in by the screen: a token amount the user has not touched follows the cap when it changes
  const [prefilled, setPrefilled] = useState("");
  useEffect(() => {
    // the amount the screen filled in follows the cap in ERG too, once the reserve's listing arrives (BA-06.3)
    const next = redeemPrefill({ capMax: cap?.max ?? null, amountText, prefilled, min: minAmount, token: true, decimals: denomDecimals(denom) });
    if (next) { setAmountText(next.amountText); setPrefilled(next.prefilled); }
  }, [cap?.max, issuer]); // eslint-disable-line react-hooks/exhaustive-deps
  const amount = parseUnits(amountText, denomDecimals(denom));
  const open = useMemo(() => (me ? entries.filter((e) => e.pub === me.pub && e.kind === "redeem" && (e.state !== "final" || Date.now() - e.updatedAt < 30 * 60_000) && e.state !== "abandoned") : []), [entries, me]);
  const pending = phase.k === "commit-pending";
  const pend = useResource(pending ? R.trackerState() : null, { everyMs: 60_000, enabled: pending });
  useEffect(() => { if (pending && pend.value && !pend.value.pending) setPhase({ k: "idle" }); }, [pending, pend.value]);

  const stop = (at: Stage, p: Omit<Extract<Phase, { k: "stop" }>, "k" | "at">) => setPhase({ k: "stop", at, ...p });

  // one action at a time, from the press itself: a second press before the next render does nothing
  const busy = useRef(false);
  const once = async (f: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    try { await f(); } finally { busy.current = false; }
  };
  const pick = (pk: string) => { chosen.current = true; setIssuer(pk); setKeyText(""); setAmountText(""); setPrefilled(""); setPhase({ k: "idle" }); };
  const onKey = (text: string) => {
    setKeyText(text);
    const k = parseKeyInput(text, isPublicKeyHex);
    if (k.ok && k.key !== me?.pub) pick(k.key);
  };
  const typed = parseKeyInput(keyText, isPublicKeyHex);
  const keyErr = !keyText.trim() ? undefined : !typed.ok ? (typed.reason === "point" ? t("mw.recv.addPoint") : t(`mw.pay.to.${typed.reason}`)) : typed.key === me?.pub ? t("mw.pay.to.self") : undefined;
  const nameOf = (pk: string) => payers.watch.find((w) => w.pk === pk)?.name ?? null;

  const top = useShown(phase.k);
  const guard = (f: () => Promise<void>) => f().catch((e: unknown) => stop("build", { text: t("mw.err.shape"), rule: e instanceof Error ? e.message.slice(0, 300) : undefined }));

  /**
   * Everything up to the review; nothing here signs a transaction. A build refused for its request timestamp is signed
   * again once (twice at most): too far from the tracker's clock → from the clock its answer names (the refused claim
   * taken back); not after this receiver's previous request → after that one.
   */
  /** The reserve's first box, checked by the wallet itself (round 9, A3): a reserve that did not start with the empty
   *  tree (or started with its refund clock running) is not redeemed from. Stops the flow (true) unless it is clean. */
  async function rootRefused(nft: string, at: Stage, report?: string): Promise<boolean> {
    const root = await reserveRootOf(nft, denom, net());
    if (!root.ok) { stop(at, { problem: root.problem }); return true; }
    if (root.value === null) { stop(at, { text: t("mw.red.rootUnknown") }); return true; }
    if (root.value.k === "unclean") { stop(at, { text: t("mw.red.rootUnclean"), rule: `${root.value.rule}: ${root.value.message}`, report }); return true; }
    return false;
  }

  async function prepare(retry = 0, trackerClock?: { nowMs: number; at: number }) {
    if (!me || amount === null || !issuer) return;
    if (height === null) return stop("note", { text: t("mw.res.noHeight") });
    // 1. the note
    setPhase({ k: "working", at: "note" });
    const p = await net().pairNote(issuer, me.pub, { priority: "user", denom });
    if (!p.ok) return stop("note", { problem: p.problem });
    if (p.value === null) return stop("note", { text: t("mw.recv.noNote") });
    let expect: RedemptionExpectation;
    try {
      const c = checkNoteForRedemption(parseStoredNote(p.value), tok ? { issuer, recipient: me.pub, amount, denomination: denom } : { issuer, recipient: me.pub, amount });
      if (!c.ok) return stop("note", { text: t(`mw.red.rule.${c.rule}`), rule: `${c.rule}: ${c.message}` });
      expect = c.expect;
    } catch { return stop("note", { problem: localProblem("shape") }); }
    // the reserve that pays it: its first box checked BEFORE the build request, so an unclean or unknown root does not
    // use up a build of this pair (round 9 review, item 5). The tracker names the reserve by a box id; every box of a
    // reserve holds its NFT, so one spent since still names it. One /v1 does not have yet: the check after the build.
    const pre = listed ?? (await net().reservesOf(issuer, { priority: "user" }).then((l) => (l.ok ? l.value.find((r) => r.owner === issuer && r.token === tokenIdOf(denom) && r.nft === TRACKER_NFT) ?? null : null)));
    if (pre) {
      const lb = await net().box(pre.box, { priority: "user" });
      if (!lb.ok && lb.problem.kind !== "not-found") return stop("note", { problem: lb.problem });
      const preNft = lb.ok ? lb.value.box.tokens[0]?.tokenId : undefined;
      if (preNft && (await rootRefused(preNft, "note"))) return;
    }
    // 2. no commit in flight (a build now would read a tracker box about to be spent)
    setPhase({ k: "working", at: "commit" });
    const st = await net().trackerState({ priority: "user" });
    if (!st.ok) return stop("commit", { problem: st.problem });
    if (st.value.pending) return setPhase({ k: "commit-pending", tx: st.value.pending.tx });
    const pt = await net().pendingTx({ priority: "user" });
    if (!pt.ok) return stop("commit", { problem: pt.problem });
    if (pt.value.txId) return setPhase({ k: "commit-pending", tx: pt.value.txId });
    // 3. the signed build request (the key signs a request, not a transaction)
    setPhase({ k: "working", at: "request" });
    let body: string;
    let claimed: number;
    try {
      const now = trackerClock ? trackerClock.nowMs + (Date.now() - trackerClock.at) : net().clock.now();
      claimed = await vault.journal.claimTimestamp(buildScope(me.pub), now);
      const ts = BigInt(claimed);
      body = await vault.withSecret("build-request", (sk) => signedBuildRequest(sk, tok
        ? { issuer, recipient: me.pub, amount, issuerSignature: expect.issuerSignature, requestTimestamp: ts, denomination: denom }
        : { issuer, recipient: me.pub, amount, issuerSignature: expect.issuerSignature, requestTimestamp: ts }).body);
    } catch (e) { return stop("request", { text: verr(e) }); }
    // 4. the build, kept as raw text
    setPhase({ k: "working", at: "build" });
    const b = await net().build(body, { priority: "user" });
    if (!b.ok) {
      const bp = b.problem;
      if (bp.kind === "waiting-chain") return setPhase({ k: "waiting-chain", txId: bp.txId });
      if ((bp.kind === "clock-skew" || bp.kind === "future-ts") && retry < 2) {
        net().clock.reset();
        if (bp.trackerNowMs === undefined) return prepare(retry + 1);
        // one scope per receiver for ERG and tokens alike (review LOW-5, kept): the tracker keeps one last request_timestamp per recipient (redemption_build.rs)
        await vault.journal.rewindTimestamp(buildScope(me.pub), claimed, Math.max(0, bp.trackerNowMs - 1));
        return prepare(retry + 1, { nowMs: bp.trackerNowMs, at: Date.now() });
      }
      if (bp.kind === "stale-ts" && bp.previousTs !== undefined && retry < 2) {
        await vault.journal.claimTimestamp(buildScope(me.pub), bp.previousTs); // the next claim comes after it
        return prepare(retry + 1, trackerClock);
      }
      return stop("build", { problem: bp });
    }
    let build;
    try { build = parseBuildResponse(b.value); } catch (e) {
      if (e instanceof TrackerRefusal) return stop("build", { problem: localProblem("refused", e.reason), report: b.value });
      return stop("build", { text: t("mw.red.buildBad"), rule: e instanceof ShapeError || e instanceof JsonSyntaxError ? e.message : undefined, report: b.value });
    }
    // 5. both boxes from the chain
    setPhase({ k: "working", at: "chain" });
    const rb = await net().box(build.reserveBoxId, { priority: "user" });
    if (!rb.ok) return stop("chain", { problem: rb.problem });
    const tb = await net().box(build.trackerBoxId, { priority: "user" });
    if (!tb.ok) return stop("chain", { problem: tb.problem });
    if (rb.value.spentBy || tb.value.spentBy) return stop("chain", { text: t("mw.red.boxSpent"), report: b.value });
    // a token redemption also spends the tracker's fee boxes: each one read from /v1 too (unspent, hashing to its id),
    // so that L1 and the vault see every box the transaction spends
    const inputs: ErgoBox[] = [rb.value.box];
    if (tok) {
      const ids = build.unsigned.inputs.slice(1).map((i) => i.boxId);
      if (ids.length === 0 || ids.length + 1 > TOKEN_REDEEM_MAX_INPUTS) return stop("chain", { text: t("mw.red.l1Failed"), rule: `reserve-input: ${ids.length + 1} inputs`, report: b.value });
      for (const id of ids) {
        const fb = await net().box(id, { priority: "user" });
        if (!fb.ok) return stop("chain", { problem: fb.problem });
        if (fb.value.spentBy) return stop("chain", { text: t("mw.red.boxSpent"), report: b.value });
        inputs.push(fb.value.box);
      }
    }
    // the reserve the tracker built from, whatever it is: its first box checked too (the same NFT as before the build is
    // remembered, so no second read)
    const rootNft = rb.value.box.tokens[0]?.tokenId;
    if (!rootNft) return stop("chain", { text: t("mw.red.l1Failed"), rule: "reserve-nft: the reserve box holds no token", report: b.value });
    if (await rootRefused(rootNft, "chain", b.value)) return;
    const chain: ChainBoxes = { inputs, dataInputs: [tb.value.box] };
    // 6. L1
    setPhase({ k: "working", at: "l1" });
    const tip = height;
    const l1 = checkRedemption(build, chain, { ...expect, currentTrackerBoxId: st.value.trackerBox ?? undefined, tipHeight: tip });
    if (!l1.ok) return stop("l1", { text: t("mw.red.l1Failed"), rule: `${l1.rule}: ${l1.message}`, report: b.value });
    // 7. L2: the reserve contract itself, at the next block's height
    setPhase({ k: "working", at: "l2" });
    let l2: L2Result;
    try { l2 = checkRedemptionContract(l1, chain, tip + 1, await loadContractAvl()); } catch (e) {
      return stop("l2", { text: t("mw.red.l2Error"), rule: e instanceof Error ? e.message.slice(0, 300) : undefined, report: b.value });
    }
    if (!l2.ok) return stop("l2", { text: t("mw.red.l2Failed"), rule: `${l2.rule ?? "?"}: ${l2.message ?? ""}`, report: b.value, l2 });
    setPhase({ k: "review", l1, chain, l2, tip, build: b.value });
  }

  async function sign() {
    if (phase.k !== "review" || !me) return;
    const { l1, tip } = phase;
    const chainInputs = phase.chain.inputs;
    setPhase({ k: "sending" });
    let entry: JournalEntry;
    try {
      entry = await vault.signToJournal("redeem", (sk) => {
        const s = signRedemption(l1, sk);
        const body = redemptionSubmitBody(l1, s);
        // a token redemption: amount and payout in the token's raw units, the ERG box with them, the fee the tracker's
        const meta: Record<string, string> = l1.token
          ? { issuer: l1.expect.issuer, amount: l1.expect.amount.toString(), newRedeemed: l1.build.newAlreadyRedeemed.toString(), payout: l1.payout.toString(), fee: l1.fee.toString(), trackerBox: l1.build.trackerBoxId, reserveBox: l1.build.reserveBoxId, denom: l1.denom, erg: l1.payoutErg.toString(), feePaidBy: l1.feePaidBy }
          : { issuer: l1.expect.issuer, amount: l1.expect.amount.toString(), newRedeemed: l1.build.newAlreadyRedeemed.toString(), payout: l1.payout.toString(), fee: l1.fee.toString(), trackerBox: l1.build.trackerBoxId, reserveBox: l1.build.reserveBoxId };
        const rebuilt = submitBodyOf({ signedRaw: s.signedRaw, unsignedRaw: l1.build.unsignedRaw, issuer: meta.issuer, recipient: l1.expect.recipient, amount: l1.expect.amount, newRedeemed: l1.build.newAlreadyRedeemed });
        if (rebuilt !== body) throw new Error("the submit body cannot be rebuilt from the journal");
        // every box the transaction spends (BA-03: a token redemption's fee boxes too), so a conflict on any is seen
        return { txId: s.txId, signedRaw: s.signedRaw, unsignedRaw: l1.build.unsignedRaw, inputs: redemptionInputIds(l1.build.unsigned, chainInputs), meta, height: tip };
      }, { inputBoxes: phase.chain.inputs });
    } catch (e) { return stop("l2", { text: isVaultError(e) ? verr(e) : t("mw.red.signFailed"), atSigning: true }); }
    // recorded: from here on the entry tells what happened, never "nothing was signed"
    let r: Submitted | undefined;
    // a send that threw (the browser's storage, say): the entry stays signed, with «Submit again» under it
    try { r = await submitEntry(vault, entry); } catch { r = undefined; }
    setPhase({ k: "sent", id: entry.id, warn: r?.warn, first: r });
  }

  const stageItems = (at: Stage, failed: boolean): StepItem[] => STAGES.map((s, i) => ({
    id: s, label: t(`mw.red.stage.${s}`), state: i < STAGES.indexOf(at) ? "done" : i === STAGES.indexOf(at) ? (failed ? "fail" : "now") : "todo",
  }));
  const sentEntry = phase.k === "sent" ? entries.find((e) => e.id === phase.id) ?? null : null;
  const ok = amount !== null && view !== null && amount >= minAmount && amount <= maxNow;

  // what stands in the way with this payer (leaving with the deposit, no deposit): said on the form too, not in the list only
  const row = rows.find((x) => x.pk === issuer);
  const standing = row ? payerSub(t, row, payers.reserves, height) : null;
  const inbox = payers.inbox.state.k;
  const nobody = payers.inbox.state.k === "list" && payers.inbox.state.list.refused === 0;
  const recent = entries.filter((e) => me && e.pub === me.pub && e.kind === "redeem").slice(0, 5);
  // those with something to take come first, the order of the list otherwise
  const canOf = (r: PayerRow) => takeFrom(r, payers.reserves).take?.amount ?? 0n;
  const people: Known[] = [...rows.filter((r) => canOf(r) > 0n), ...rows.filter((r) => canOf(r) === 0n)].map((r) => {
    const x = payerSub(t, r, payers.reserves, height);
    const can = canOf(r);
    return { pk: r.pk, name: r.name, sub: <span className={x.warn ? "warn" : undefined}>{x.sub}</span>, value: r.read.k === "note" ? <Amt raw={can} denom={denom} tone={can > 0n ? "up" : undefined} /> : "—" };
  });
  const l1 = phase.k === "review" ? phase.l1 : null;
  const still = phase.k === "working" || phase.k === "sending" || pending;

  return (
    <Gate vault={vault} state={state}>
      <div className="pw-flow">
        <div className="pw-flow-m" ref={top}>
          <header className="pw-head">
            <h1>{t("mw.red.h")}</h1>
            <p>{tok ? t("mw.dn.redLede", { sym: denomSymbol(denom) }) : t("mw.red.lede")}</p>
            <DenomSwitch note value={denom} onChange={(d) => { setDenom(d); setAmountText(""); setPrefilled(""); setPhase({ k: "idle" }); }} disabled={phase.k === "working" || phase.k === "review" || phase.k === "sending"} />
            <FlowSteps at={phase.k === "sent" ? 2 : phase.k === "review" || phase.k === "sending" ? 1 : 0} />
          </header>
          {/* what is under way, from the journal: it goes on after the tab was closed */}
          {open.filter((e) => e.id !== (phase.k === "sent" ? phase.id : "")).map((e) => (
            <section key={e.id} className="pw-sum"><h2>{t("mw.red.progressT", { amount: entryAmtText(t, BigInt(String(e.meta.amount ?? "0")), entryDenom(e)) })}</h2><RedeemProgress e={e} /></section>
          ))}
          <Gate vault={vault} state={state} unlocked why={t("mw.red.unlockWhy")}>
            {phase.k === "sent" && sentEntry ? (
              <section className="pw-sum" data-shown="">
                <h2>{t("mw.red.progressT", { amount: entryAmtText(t, BigInt(String(sentEntry.meta.amount ?? "0")), entryDenom(sentEntry)) })}</h2>
                {phase.warn && <Callout tone="calm">{t("mw.red.idWarn")}</Callout>}
                <RedeemProgress e={sentEntry} first={phase.first} />
                {sentEntry.state !== "signed" && sentEntry.state !== "failed" && sentEntry.state !== "final" && <p className="pw-help">{t("mw.p2.red.next3")}</p>}
                <Key onClick={() => { setAmountText(""); setPrefilled(""); setPhase({ k: "idle" }); }}>{t("mw.red.another")}</Key>
              </section>
            ) : phase.k === "review" && l1 ? (
              /* everything here is read from the checked transaction `l1`, the object sign() signs, never from the fields */
              <section className="pw-sum pw-check" data-shown="">
                <h2>{t("mw.p2.red.reviewT")}</h2>
                <p>{t("mw.p2.red.arrives")}</p>
                <div className="pw-big"><Amt raw={l1.payout} denom={l1.denom} tone="up" /></div>
                <p className="mono mw-break pw-addr">{addressOf(l1.expect.recipient)}</p>
                <Chosen pk={l1.expect.issuer} name={nameOf(l1.expect.issuer)}><small>{t("mw.p2.red.who")}</small></Chosen>
                <dl className="pw-lines">
                  <div><dt>{t("mw.p2.red.sum")}</dt><dd><Amt raw={l1.expect.amount} denom={l1.denom} /></dd></div>
                  {l1.token && <div><dt>{t("mw.dn.redBox")}<small>{t("mw.dn.redBoxSub")}</small></dt><dd><Erg nano={l1.payoutErg} /></dd></div>}
                  <div><dt>{t("mw.p2.red.fee")}<small>{t(l1.token ? "mw.dn.redFeeSub" : "mw.red.rowFeeSub")}</small></dt><dd><Erg nano={l1.fee} /></dd></div>
                </dl>
                <p className="t-small"><Tag tone="ok" glyph="✓">L1</Tag> <Tag tone="ok" glyph="✓">L2</Tag> {t("mw.red.checked", { n: phase.l2.eval?.checks.length ?? 0 })}</p>
                {l1.token && <p className="t-small">{t("mw.dn.redPaysB", { sym: l1.token.symbol, n: l1.feeInputs })}</p>}
                <p className="pw-help">{t("mw.red.reserveAfter", { v: l1.token ? amtText(l1.reserveAfter.tokens[1]?.amount ?? 0n, l1.denom) : ergText(l1.reserveAfter.value) })}</p>
                <details className="pw-small">
                  <summary>{t("mw.p2.red.details")}</summary>
                  <TxReview tx={l1.build.unsigned} inputs={phase.chain.inputs} dataInputs={phase.chain.dataInputs} signers={[me!.pub]} height={phase.tip + 1} txId={l1.txId}
                    rows={l1.token ? [
                      { label: t("mw.red.rowAmount"), value: <Amt raw={l1.expect.amount} denom={l1.denom} /> },
                      { label: t("mw.dn.redBox"), sub: t("mw.dn.redBoxSub"), value: <Erg nano={l1.payoutErg} /> },
                      { label: t("mw.red.rowFee"), sub: t("mw.dn.redFeeSub"), value: <Erg nano={l1.fee} /> },
                    ] : [
                      { label: t("mw.red.rowAmount"), value: <Erg nano={l1.expect.amount} /> },
                      { label: t("mw.red.rowFee"), sub: t("mw.red.rowFeeSub"), value: <Erg nano={l1.fee} sign="owe" /> },
                    ]}
                    sum={{ label: t("mw.red.rowPayout"), value: <Amt raw={l1.payout} denom={l1.denom} tone="up" />, tone: "up" }}
                    extra={(
                      <>
                        <button type="button" className="textlink t-small" aria-expanded={showXray} onClick={() => setShowXray(!showXray)}>{showXray ? t("mw.red.hideXray") : t("mw.red.showXray")}</button>
                        {showXray && phase.l2.eval && <ContractXray evaluation={phase.l2.eval} mode="compact" title={t("mw.red.xrayT")} />}
                      </>
                    )} />
                </details>
                <Key variant="metal" size="lg" hold block onAct={() => void once(sign)}>{t("mw.red.hold", { amount: amtText(l1.payout, l1.denom) })}</Key>
                <Key variant="quiet" onClick={() => setPhase({ k: "idle" })}>{t("mw.cancel")}</Key>
              </section>
            ) : (
              <div className="pw-steps">
                <section>
                  <h2>{t("mw.p2.red.who")}</h2>
                  {issuer ? (
                    <Chosen pk={issuer} name={nameOf(issuer)} onChange={still ? undefined : () => pick("")}>
                      {view && <small>{t("mw.red.noteLine", { total: amtText(view.total, denom), redeemed: amtText(view.redeemed, denom), now: amtText(view.redeemableNow, denom) })}</small>}
                      {standing?.warn && <small className="warn">{standing.sub}</small>}
                      {pair.value === null && pair.at !== null && !pair.problem && <small className="warn">{t("mw.recv.noNote")}</small>}
                    </Chosen>
                  ) : (
                    <>
                      {people.length === 0 && (inbox === "reading" ? <p className="pw-help">{t("mw.pw.reading")}</p>
                        : inbox === "failed" ? <p className="pw-help warn">{t("mw.pw.take.failed")}</p>
                          : (
                            <div className="pw-none">
                              {/* «nobody» is said only by the whole signed list; without it a payer comes from a receipt */}
                              <p><b>{t(nobody ? "mw.p2.red.empty" : "mw.red.noIssuersT")}</b></p>
                              <p>{t(nobody ? "mw.p2.red.emptyB" : "mw.red.noIssuersB")}</p>
                              <Key to="/wallet/mainnet/receive" icon="request">{t("mw.nav.receive")}</Key>
                            </div>
                          ))}
                      {people.length > 0 && !payers.sum.whole && inbox !== "reading" && <p className="pw-help">{t("mw.pw.list.part")}</p>}
                      <KnownList people={people} onPick={pick} label={t("mw.p2.red.who")} />
                      <KeyField text={keyText} onText={onKey} label={t("mw.p2.pick.keyL")} help={t("mw.p2.pick.keyHelp")} error={keyErr} />
                    </>
                  )}
                </section>
                {issuer && (
                  <>
                    <section>
                      <h2>{t("mw.p2.pay.much")}</h2>
                      {view && view.redeemableNow < minAmount && <Callout tone="calm">{view.stage === "committed" ? t("mw.red.nothing") : t(`mw.recv.wait.${view.stage}`)} <TimeHint k="note" /></Callout>}
                      <Field label={tok ? t("mw.dn.redAmount", { sym: denomSymbol(denom) }) : t("mw.red.amount")} help={tok ? t("mw.dn.redAmountHelp", { min: amtText(minAmount, denom) }) : t("mw.red.amountHelp", { min: ergText(REDEEM_MIN), fee: ergText(REDEEM_FEE) })}
                        error={amountText && !(view && maxNow < minAmount) && (amount === null || (view && (amount > maxNow || amount < minAmount))) ? t("mw.red.amountBad", { min: amtText(minAmount, denom), max: amtText(maxNow, denom) }) : undefined}>
                        <AmountInput value={amountText} onChange={setAmountText} unit={denomSymbol(denom)} max={view ? { label: t("mw.red.all"), disabled: !cap, onMax: () => { if (cap) setAmountText(unitsInput(cap.max, denomDecimals(denom))); } } : undefined} />
                      </Field>
                      {view && tok && !cap && <p className="pw-help">{t("mw.dn.redCapUnknown", { sym: denomSymbol(denom) })}</p>}
                      {cap?.keptOne && listed && <p className="pw-help">{tok ? t("mw.dn.redKeepOne", { max: amtText(maxNow, denom), left: amtText(listed.collateral, denom), sym: denomSymbol(denom) }) : t("mw.red.keepBox", { max: amtText(maxNow, denom), left: amtText(listed.collateral, denom) })}{listed.pendingRedemption > 0n && <> {t("mw.dn.redPending", { pending: amtText(listed.pendingRedemption, denom) })}</>}</p>}
                      {amount !== null && amount >= minAmount && (!view || amount <= maxNow) && (
                        <dl className="pw-lines">
                          <div><dt>{t("mw.p2.red.fee")}<small>{tok ? t("mw.dn.redFeeSub") : t("mw.red.rowFeeSub")}</small></dt><dd>{tok ? t("mw.dn.feeTracker") : <Erg nano={REDEEM_FEE} />}</dd></div>
                          <div><dt>{t("mw.p2.red.arrives")}{tok && <small>{t("mw.dn.redPayoutWhy", { erg: ergText(TOKEN_RECIPIENT_BOX_NANOERG) })}</small>}</dt><dd><Amt raw={tok ? amount : payoutOf(amount)} denom={denom} tone="up" /></dd></div>
                        </dl>
                      )}
                    </section>
                    {phase.k === "working" && <Steps label={t("mw.red.stepsAria")} items={stageItems(phase.at, false)} />}
                    {phase.k === "commit-pending" && (
                      <Callout tone="calm" title={t("mw.red.commitT")}>
                        {t("mw.red.commitB")} {phase.tx && <ChainLink kind="tx" id={phase.tx} />}
                        <span className="mw-reason">{t("mw.red.commitAuto")}</span>
                      </Callout>
                    )}
                    {phase.k === "waiting-chain" && (
                      <Callout tone="calm" title={t("mw.red.waitT")}>
                        {t("mw.red.waitB")} {phase.txId && <ChainLink kind="tx" id={phase.txId} />}
                        <span className="mw-reason">{t("mw.time.redeem")}</span>
                      </Callout>
                    )}
                    {phase.k === "stop" && (
                      <div className="pw-steps" data-shown="">
                        <Steps label={t("mw.red.stepsAria")} items={stageItems(phase.at, true)} />
                        <Callout tone="alarm" title={t("mw.red.stopT")}>
                          {phase.problem ? <ProblemText p={phase.problem} what="build" /> : phase.text}
                          {phase.rule && <span className="mw-reason">{t("mw.rule")} <code>{phase.rule}</code></span>}
                          <span className="mw-reason">{phase.atSigning ? t("mw.nothingSent") : t("mw.nothingSigned")}</span>
                          {phase.report && <span className="mw-actions"><CopyReport text={phase.report} label={t("mw.red.copyBuild")} /></span>}
                        </Callout>
                        {phase.l2?.eval && <ContractXray evaluation={phase.l2.eval} focus={phase.l2.rule ? [phase.l2.rule] : undefined} mode="compact" title={t("mw.red.xrayT")} />}
                      </div>
                    )}
                    <Key variant="primary" size="lg" block disabled={!ok || still} onClick={() => void once(() => guard(() => prepare()))}>
                      {phase.k === "working" ? t(`mw.red.stage.${phase.at}`) : phase.k === "sending" ? t("mw.red.sending") : t("mw.red.prepare")}
                    </Key>
                    <p className="pw-help">{t("mw.p2.red.still")}</p>
                  </>
                )}
              </div>
            )}
          </Gate>
          {pair.problem && <p className="pw-help"><ProblemText p={pair.problem} what="read" /></p>}
        </div>
        <aside className="pw-flow-s">
          {/* the steps ahead: on the sent screen they are behind, the progress above says where it is */}
          {phase.k !== "sent" && (
            <section>
              <h2>{t("mw.p2.red.nextT")}</h2>
              <ol className="mw-facts">
                <li>{t("mw.p2.red.next1")}</li>
                <li>{t("mw.p2.red.next2")}</li>
                <li>{t("mw.p2.red.next3")}</li>
              </ol>
            </section>
          )}
          {recent.length > 0 && (
            <section>
              <h2>{t("mw.red.recentT")}</h2>
              <ul className="mw-hrows">{recent.map((e) => <HistRow key={e.id} e={e} />)}</ul>
              <p className="pw-help"><Link className="pw-link" to="/wallet/mainnet/activity">{t("mw.nav.activity")}</Link></p>
            </section>
          )}
          <details className="pw-small">
            <summary>{t("mw.red.howT")}</summary>
            <ul className="mw-facts">
              <li>{t("mw.red.prepareHint")}</li>
              <li>{t("mw.red.how1")}</li>
              <li>{t("mw.red.how2")}</li>
              <li>{t("mw.red.how3")}</li>
              <li>{tok ? t("mw.dn.redHow4", { sym: denomSymbol(denom) }) : t("mw.red.how4", { fee: ergText(REDEEM_FEE) })}</li>
            </ul>
            <dl className="pw-lines">
              <div><dt>{t("mw.red.feeL")}</dt><dd>{tok ? t("mw.dn.feeTracker") : <Erg nano={REDEEM_FEE} />}</dd></div>
              <div><dt>{t("mw.red.minL")}</dt><dd><Amt raw={minAmount} denom={denom} /></dd></div>
            </dl>
          </details>
        </aside>
      </div>
    </Gate>
  );
}
