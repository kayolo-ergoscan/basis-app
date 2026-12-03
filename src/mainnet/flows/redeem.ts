// The receiver's side of a note (design §3.2, §6.2 "Receive", "Redeem"): what the tracker says about the pair, what is
// redeemable now (only the committed total counts), and what a redemption pays out (the amount minus the miner fee,
// paid by the recipient for ERG reserves).
import { MIN_BOX_NANOERG, REDEEM_MAX_FEE_NANOERG, type StoredNote } from "../tx";
import type { Problem } from "../net";
import { unitsInput } from "./amount";

export type NoteStage = "local" | "pending" | "committed";

export interface NoteView {
  /** The note's cumulative total at the tracker. */
  total: bigint;
  redeemed: bigint;
  /** total − redeemed: what the issuer still owes on this note. */
  outstanding: bigint;
  /** The total the chain has committed (null: none yet). */
  committed: bigint | null;
  /** What a redemption can take now (the tracker's `redeemable_amount`, which follows the committed total). */
  redeemableNow: bigint;
  stage: NoteStage;
  confirmedHeight: number | null;
  timestamp: bigint;
}

export function noteView(n: StoredNote): NoteView {
  const c = n.confirmation;
  const committed = c?.confirmedTotalDebt ?? null;
  const stage: NoteStage = committed !== null && committed === n.amountCollected ? "committed" : c?.status === "pending" ? "pending" : "local";
  const outstanding = n.amountCollected > n.amountRedeemed ? n.amountCollected - n.amountRedeemed : 0n;
  return {
    total: n.amountCollected,
    redeemed: n.amountRedeemed,
    outstanding,
    committed,
    redeemableNow: stage === "committed" ? c?.redeemableAmount ?? 0n : 0n,
    stage,
    confirmedHeight: c?.confirmedHeight ?? null,
    timestamp: n.timestamp,
  };
}

/**
 * What a key still owes one receiver on its newest note (round 9, BA-06.6): the larger of the journal's signed total and
 * the tracker's (a later note may come from another device) less what the pair has redeemed, never below 0. null while
 * the tracker's pair is not read (the screen then shows the signed total, said as such).
 */
export function owedOnNote(signedTotal: bigint, tracker: Pick<NoteView, "total" | "redeemed"> | null): bigint | null {
  if (tracker === null) return null;
  const total = tracker.total > signedTotal ? tracker.total : signedTotal;
  return total > tracker.redeemed ? total - tracker.redeemed : 0n;
}

/** The miner fee a redemption pays out of the payout (the tracker builds with at most this, L1 `fee-limit`). */
export const REDEEM_FEE = REDEEM_MAX_FEE_NANOERG;
/** The smallest redemption: the payout must be at least one box (0.001 ERG) after the fee. */
export const REDEEM_MIN = MIN_BOX_NANOERG + REDEEM_FEE;

export const payoutOf = (amount: bigint, fee: bigint = REDEEM_FEE): bigint => (amount > fee ? amount - fee : 0n);

/**
 * The most a token redemption can take now (review LOW-3): the note's redeemable amount, and no more than the
 * reserve's tokens less what redemptions waiting for the chain will take (`pending`, the tracker's listing) less one
 * raw unit, which the token reserve layout keeps in the box (tokens(1) must stay; the check in tx/redemption refuses a
 * build that empties it). The caller passes the collateral only when it knows it: while it does not, there is no
 * "All" and no prefill (second review LOW-3).
 */
export function tokenRedeemMax(redeemableNow: bigint, collateral: bigint, pending: bigint = 0n): { max: bigint; keptOne: boolean } {
  const left = collateral - (pending > 0n ? pending : 0n);
  const room = left > 1n ? left - 1n : 0n;
  return room < redeemableNow ? { max: room, keptOne: true } : { max: redeemableNow, keptOne: false };
}

/**
 * The most an ERG redemption can take now (round 9, BA-06.3): the note's redeemable amount, and no more than the
 * issuer's reserve less what redemptions waiting for the chain will take (`pending`) less one box (0.001 ERG), which the
 * reserve's output must keep. Only a cap for «All» and the prefill: with no listing of the reserve the screen keeps the
 * note's figure, and the build check reads the reserve box itself.
 */
export function ergRedeemMax(redeemableNow: bigint, collateral: bigint, pending: bigint = 0n): { max: bigint; keptOne: boolean } {
  const room = collateral - (pending > 0n ? pending : 0n) - MIN_BOX_NANOERG;
  const r = room > 0n ? room : 0n;
  return r < redeemableNow ? { max: r, keptOne: true } : { max: redeemableNow, keptOne: false };
}

/**
 * The Redeem screen's prefill (second review LOW-3), as a step: when the cap is known (`capMax`), an amount the user
 * has not touched becomes the cap (or is cleared when the cap falls below `min`). Untouched is "" for ERG, as before;
 * for a token also the amount the screen itself filled in last (`prefilled`), so it follows a cap that changes.
 * Returns the new { amountText, prefilled }, or null for no change. While the cap is unknown, nothing is filled.
 */
export function redeemPrefill(o: { capMax: bigint | null; amountText: string; prefilled: string; min: bigint; token: boolean; decimals: number }): { amountText: string; prefilled: string } | null {
  if (o.capMax === null) return null;
  const untouched = o.amountText === "" || (o.token && o.amountText === o.prefilled);
  if (!untouched) return null;
  if (o.capMax >= o.min) {
    const v = unitsInput(o.capMax, o.decimals);
    return v === o.amountText ? null : { amountText: v, prefilled: v };
  }
  return o.amountText === "" ? null : { amountText: "", prefilled: "" };
}

/** Can this amount be redeemed now? */
export function redeemableAmount(amount: bigint | null, v: NoteView): "ok" | "below-min" | "above" | "none" {
  if (v.redeemableNow < REDEEM_MIN) return "none";
  if (amount === null || amount < REDEEM_MIN) return "below-min";
  if (amount > v.redeemableNow) return "above";
  return "ok";
}

/** What a redemption's journal entry keeps to submit it again after a reload: the spliced `partial_tx` (signedRaw), the
 *  build's own `unsigned_tx` text (unsignedRaw), and the four plain fields. */
export interface RedeemRecord { signedRaw: string; unsignedRaw: string; issuer: string; recipient: string; amount: bigint; newRedeemed: bigint }

/**
 * The box ids a redemption's journal entry keeps (round 9, BA-03): every input the transaction spends, in its order (the
 * reserve box first; a token redemption also spends the tracker's fee boxes), so that the watcher sees a conflict on any
 * of them (spentElsewhere) and the entry does not wait as "sent" forever. Throws when the boxes read from the chain are
 * not the transaction's inputs one for one (a mix-up there must not be recorded).
 */
export function redemptionInputIds(unsigned: { inputs: readonly { boxId: string }[] }, chainInputs: readonly { boxId: string }[]): string[] {
  const ids = unsigned.inputs.map((i) => i.boxId);
  if (ids.length === 0 || ids.length !== chainInputs.length || ids.some((id, i) => chainInputs[i].boxId !== id)) throw new Error("the boxes read from the chain are not the redemption's inputs");
  return ids;
}

/** The `POST /redemption/submit` body rebuilt from the journal: byte for byte what `redemptionSubmitBody` wrote at
 *  signing time (the Redeem screen compares the two before it records anything). */
export const submitBodyOf = (r: RedeemRecord): string =>
  `{"signed_tx":${r.signedRaw},"unsigned_tx":${r.unsignedRaw},` +
  `"issuer_pubkey":${JSON.stringify(r.issuer)},"recipient_pubkey":${JSON.stringify(r.recipient)},` +
  `"redeemed_amount":${r.amount},"new_already_redeemed":${r.newRedeemed}}`;

/**
 * What a `POST /redemption/submit` answer means for a recorded redemption (money review P1-2). The tracker uses the
 * build up before anything else (validate_and_consume), so after an earlier attempt a 409 most likely means that attempt
 * went through; and only two of its 500s are definite (tracker round 5b, F7):
 * - "sent": the tracker broadcast it (2xx), or it said the node did not answer and it follows the transaction itself;
 * - "in-doubt": the build was already used and an earlier attempt was made: follow the transaction, do not submit again;
 * - "failed": nothing was broadcast (first-attempt 409, 400, 404, 413, "did not accept", "cannot record … did not
 *   submit"); the watcher still follows its id for a while, the chain has the last word;
 * - "unknown": no clear answer (timeout, network, 408, other 5xx, 429): it may be on its way; keep it, follow it, and
 *   offer the same bytes again.
 * `priorAttempts` = the entry's sendAttempts before this attempt's markSending.
 */
export type SubmitVerdict = "sent" | "in-doubt" | "failed" | "unknown";

export function submitVerdict(problem: Problem | null, priorAttempts: number): SubmitVerdict {
  if (problem === null || problem.kind === "submit-unknown") return "sent";
  if (problem.kind === "replaced") return priorAttempts > 0 ? "in-doubt" : "failed";
  if (problem.kind === "not-submitted" || problem.kind === "refused" || problem.kind === "not-found" || problem.kind === "too-large") return "failed";
  return "unknown";
}
