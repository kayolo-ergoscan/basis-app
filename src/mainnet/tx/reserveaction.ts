// The reserve's own actions, built by the wallet from a reserve box (read on /v1) and boxes at P2PK(app key)
// (design §9; tracker contract/basis.es, read at its current text):
//
//   top-up          #0 = 10   [reserve + amount, change?, fee]   inputs [reserve, payer boxes…]  reserve: no signature
//   refund start    #0 = 20   [reserve with R7 = tip + 10, change?, fee]   inputs [reserve, owner boxes…]  owner signs
//   refund complete #0 = 30   [everything − fee to P2PK(owner), fee]        inputs [reserve]              owner signs
//
// What the contract asks (basis.es line numbers):
//   • every action: #0 is a Byte (l. 223); OUTPUTS(#0 % 10) must exist, even for a completion (l. 228, read before the
//     branch); only one reserve input of this owner (l. 242); the reserve output keeps the script, the tokens, R4 and R6
//     (selfPreserved, l. 248);
//   • top-up (l. 438–445): R5 equal, R7 equal (a pending refund stays), at least 0.1 ERG added; no signature at all, so
//     anyone may top up anyone's reserve;
//   • refund start (l. 446–456): value not lower, R5 equal, the new R7 ≥ HEIGHT, the current R7 = 0 (one-shot: a
//     started refund can never be started again, and no action sets R7 back to 0), proveDlog(owner);
//   • refund completion (l. 457–465): R7 > 0, HEIGHT ≥ R7 + 43 200, proveDlog(owner); the outputs are free.
//
// The wallet's own rules on top (stricter than the contract): only an ERG reserve under the pinned tree and bound to
// our tracker; no top-up of a reserve in refund (the contract allows it, the money would only wait for the owner's
// completion); exactly the outputs above, R4–R6 byte for byte and R7 as the action needs it, the miner fee exactly
// 0.001 ERG, every token of the wallet's boxes to its change, the reserve NFT kept (a completion puts it into the
// owner's output: nothing is burned), every output at most MaxBoxSize (4096 bytes). A reserve without R7 reads as
// R7 = 0, as the contract reads it (`SELF.R7[Long].getOrElse(0L)`, l. 234: "Absent or 0 = no refund pending"): a
// top-up keeps it without R7 (l. 443 compares getOrElse(0L)), a refund start writes R7 (l. 454 reads
// `selfOut.R7[Long].get`). R8 and R9 are read nowhere in the contract (selfPreserved, l. 248–253, compares the script,
// the tokens, R4 and R6; the top-up and the start add R5 and R7, l. 441–444 and 451–456), so anyone's top-up may add
// them, even padding the box to 4096 bytes: the wallet reads such a reserve and its own top-up or start writes R4–R7
// only, which drops them (keeping them could push the new box past 4096 bytes when R7 or the value grows).
//
// Token reserves (basis-token.es, the same actions and #0 values): the box holds exactly [NFT × 1, token × amount]
// and its ERG may never go down (ergPreserved). A top-up adds tokens (≥ 1 raw unit for the contract, the token's
// floor for the wallet) and keeps the ERG, plus any change dust below 0.001 ERG; the refund start keeps both tokens
// and the value (plus dust); the completion pays the fee from the box's own ERG (0.002 ERG at creation) and hands the
// owner the rest with both tokens. Every action names its denomination (`want.denom`, ERG by default): a token
// reserve is refused unless the caller asked for that very token.
import { bytesToHex, hexToBytes } from "../../protocol/bytes";
import { isValidPublicKey } from "../../protocol/keys";
import { decodeRegister, encodeAvlTree } from "../../protocol/registerCodec";
import { EMPTY_AVL_DIGEST_HEX, encodeLong } from "../../protocol/registers";
import {
  ACTION_REFUND_COMPLETE, ACTION_REFUND_START, ACTION_TOP_UP, BROADCAST_BODY_MAX_BYTES, EMPTY_RESERVE_R5, FEE_TREE_HEX, MINER_FEE_NANOERG, MIN_BOX_NANOERG, R7_NO_REFUND, RESERVE_TREE_HEX,
  TRACKER_NFT, p2pkKeyOfTree, p2pkTree,
} from "./constants";
import { utf8Length } from "./json";
import type { BoxCandidate, ErgoBox, Hex, SignedTx, UnsignedTx } from "./model";
import type { Denomination } from "./messages";
import { mergedTokens, outputHeight, type CheckResult } from "./p2pk";
import { sameTokenList, tokenTotalsOf, tokensLess } from "./tokenreserve";
import { TOKEN_RESERVE_TREE_HEX, reserveDenomOfBox, reserveTokenOf, reserveTreeOf, type ReserveToken } from "./tokens";
import { proveDlog, publicKeyOf, verifyDlog, type ProveOptions } from "./provedlog";
import { boxIdHolds, bytesToSign, computeTxId, oversizedOutput, oversizedText, signedTxToNodeJson } from "./serialize";

/** basis.es `refundPeriod` (l. 231): blocks between the refund start (R7) and its completion, about 60 days. */
export const REFUND_PERIOD_BLOCKS = 43_200;
/** R7 of a refund start: the tip + 10 (the contract needs R7 ≥ HEIGHT of the block that includes it, l. 454). */
export const REFUND_START_AHEAD = 10;
/** The highest R7 the wallet signs for a start built at `tip`: a later R7 only delays the completion. */
export const REFUND_START_MAX_AHEAD = 20;
/** basis.es l. 444: a top-up adds at least 0.1 ERG. */
export const TOP_UP_MIN_NANOERG = 100_000_000n;

export type ReserveActionKind = "topup" | "refund-start" | "refund-end";

const ACTION_OF: Record<ReserveActionKind, number> = { topup: ACTION_TOP_UP, "refund-start": ACTION_REFUND_START, "refund-end": ACTION_REFUND_COMPLETE };

/** Context variable #0 of the reserve input: a Byte constant (02‖b), action × 10 + the reserve output's index (0). */
export const actionVar = (kind: ReserveActionKind): Hex => `02${ACTION_OF[kind].toString(16).padStart(2, "0")}`;

// ─── the reserve box ────────────────────────────────────────────────────────────────────────────

export type ReserveReadRule = "box-id" | "contract" | "tokens" | "registers" | "tracker";

export interface ReserveInfo {
  box: ErgoBox;
  /** R4: the owner's key. */
  owner: Hex;
  /** Token 0: the reserve NFT. */
  nft: Hex;
  /** R7: 0 = no refund started (or no R7 at all); otherwise the height the refund counts from. */
  refundHeight: bigint;
  /** "erg", or "token:<id>" for a token reserve. */
  denom: Denomination;
  /** The token of a token reserve (null: ERG). */
  token: ReserveToken | null;
  /** What the reserve holds in its denomination: nanoERG (the box value) or raw token units (tokens(1)). */
  collateral: bigint;
}

/**
 * Reads a reserve box the wallet may act on: it hashes to its id, sits under the pinned ERG contract (a legacy template
 * or a token reserve is refused), holds exactly its NFT, R4 a valid key, R5 an AvlTree, R6 our tracker's NFT and R7 a
 * Long ≥ 0, each one canonical constant. R7 may be absent (nothing after R6): it reads as 0, as the contract reads it
 * (l. 234, getOrElse(0L)) and the tracker too (wallet-t3). R8 and R9 may follow R7 with any value: the contract never
 * reads them, so anyone's top-up can add them (they mean nothing here; the wallet's own actions drop them).
 */
export function readReserve(box: ErgoBox, denom: Denomination = "erg"): { ok: true; info: ReserveInfo } | { ok: false; rule: ReserveReadRule; message: string } {
  const no = (rule: ReserveReadRule, message: string) => ({ ok: false as const, rule, message });
  if (!boxIdHolds(box)) return no("box-id", "the reserve box does not hash to its id");
  const token = reserveTokenOf(denom);
  if (token === undefined) return no("contract", `the wallet does not make reserves in ${denom}`);
  if (token === null) {
    if (box.ergoTree !== RESERVE_TREE_HEX) return no("contract", box.ergoTree === TOKEN_RESERVE_TREE_HEX ? "the box is a token reserve, not an ERG reserve" : "the box is not under the current Basis ERG reserve contract (a legacy test version, a token reserve or another contract)");
    if (box.tokens.length !== 1 || box.tokens[0].amount !== 1n) return no("tokens", "the reserve does not hold exactly one NFT");
  } else {
    if (box.ergoTree !== TOKEN_RESERVE_TREE_HEX) return no("contract", `the box is not under the pinned token reserve contract (${token.symbol})`);
    if (box.tokens.length !== 2 || box.tokens[0].amount !== 1n) return no("tokens", "the token reserve does not hold exactly its NFT and one token");
    if (box.tokens[1].tokenId !== token.id) return no("tokens", `the token reserve holds another token, not ${token.symbol}`);
    if (box.tokens[1].amount < 1n) return no("tokens", "the token reserve holds no token");
  }
  const [r4, r5, r6, r7] = box.registers;
  if (box.registers.length < 3) return no("registers", "the reserve does not have R4–R6");
  let owner = "", refundHeight = -1n;
  try {
    const d4 = decodeRegister(r4);
    if (d4.type !== "GroupElement" || `07${d4.value}` !== r4 || !isValidPublicKey(d4.value)) return no("registers", "R4 is not the owner's key");
    owner = d4.value;
    const d5 = decodeRegister(r5);
    if (d5.type !== "AvlTree" || encodeAvlTree(d5) !== r5) return no("registers", "R5 is not one AvlTree");
    if (r7 === undefined) {
      refundHeight = 0n;
    } else {
      const d7 = decodeRegister(r7);
      if (d7.type !== "Long" || encodeLong(d7.value) !== r7 || d7.value < 0n) return no("registers", "R7 is not a Long refund height");
      refundHeight = d7.value;
    }
  } catch {
    return no("registers", "a register could not be read");
  }
  if (r6 !== `0e20${TRACKER_NFT}`) return no("tracker", "the reserve is bound to another tracker (R6), not ErgoScan's");
  return { ok: true, info: { box, owner, nft: box.tokens[0].tokenId, refundHeight, denom, token, collateral: token ? box.tokens[1].amount : box.value } };
}

/**
 * Whether a reserve box's tree (R5) is still the empty tree: no note was ever redeemed from that reserve (every redemption
 * inserts its pair's entry, so the digest moves). Compared by digest; R5 that is not one AvlTree is not empty.
 */
export function reserveTreeEmpty(box: Pick<ErgoBox, "registers">): boolean {
  const r5 = box.registers[1];
  if (typeof r5 !== "string") return false;
  try {
    const d = decodeRegister(r5);
    return d.type === "AvlTree" && encodeAvlTree(d) === r5 && d.digest.toLowerCase() === EMPTY_AVL_DIGEST_HEX;
  } catch {
    return false;
  }
}

export type ReserveRootRule = ReserveReadRule | "root-tree" | "root-refund";

/**
 * The first box of a reserve (the output of its T1) as a reserve must start (round 9, A3): all that readReserve asks,
 * R5 exactly the empty tree the wallet's own T1 and the tracker's template write (EMPTY_RESERVE_R5: the empty digest,
 * insert + update, 32-byte keys), and R7 absent or exactly Long 0 ("0500", nothing else that reads as 0). A first box
 * whose tree already holds entries could mark notes as redeemed before anyone was paid; one with R7 set starts its
 * refund clock at creation, so its owner could take the collateral back early. The tracker quarantines both (T3); the
 * wallet does not take its word for it.
 */
export function checkReserveRoot(box: ErgoBox, denom: Denomination = "erg"): { ok: true; info: ReserveInfo } | { ok: false; rule: ReserveRootRule; message: string } {
  const r = readReserve(box, denom);
  if (!r.ok) return r;
  if (box.registers[1] !== EMPTY_RESERVE_R5) {
    return { ok: false, rule: "root-tree", message: reserveTreeEmpty(box) ? "the reserve's first box has an empty tree with other flags or key length than a reserve takes" : "the reserve's first box already holds entries in its tree (R5): notes could be marked as redeemed before anyone was paid" };
  }
  const r7 = box.registers[3];
  if (r7 !== undefined && r7 !== R7_NO_REFUND) return { ok: false, rule: "root-refund", message: "the reserve's first box already has a refund height (R7): its refund clock started at creation" };
  return r;
}

/** readReserve in the box's own denomination (its tree and tokens tell it): for display and for signing, never as the
 *  only check before signing (L1 takes the denomination the screen asked for). */
export function readAnyReserve(box: ErgoBox): ReturnType<typeof readReserve> {
  return readReserve(box, reserveDenomOfBox(box) ?? "erg");
}

/** The refund's clock at `tip`: the completion is valid in a block at HEIGHT ≥ R7 + 43 200, the next one is tip + 1. */
export interface RefundClock {
  /** R7. */
  startedAt: bigint;
  /** R7 + 43 200: the first block that may hold the completion. */
  unlockAt: bigint;
  /** Blocks until a completion can be broadcast (0 = now). */
  blocksLeft: number;
  open: boolean;
}

export function refundClock(refundHeight: bigint, tip: number): RefundClock | null {
  if (refundHeight <= 0n) return null;
  const unlockAt = refundHeight + BigInt(REFUND_PERIOD_BLOCKS);
  const left = unlockAt - BigInt(tip + 1);
  return { startedAt: refundHeight, unlockAt, blocksLeft: left > 0n ? Number(left) : 0, open: left <= 0n };
}

// ─── building ───────────────────────────────────────────────────────────────────────────────────

const sum = (v: readonly bigint[]): bigint => v.reduce((a, b) => a + b, 0n);
const reserveInput = (box: ErgoBox, kind: ReserveActionKind) => ({ boxId: box.boxId, extension: [{ key: 0, value: actionVar(kind) }] });

function changeOutputs(owner: Hex, boxes: readonly ErgoBox[], change: bigint, h: number): BoxCandidate[] {
  const tokens = mergedTokens(boxes);
  if ((change > 0n || tokens.length > 0) && change < MIN_BOX_NANOERG) throw new Error(`change ${change} nanoERG is below ${MIN_BOX_NANOERG}: add it to the reserve or pick more boxes`);
  return change > 0n ? [{ value: change, ergoTree: p2pkTree(owner), creationHeight: h, tokens, registers: [] }] : [];
}

export interface TopUpInput {
  /** The reserve box as /v1 has it now (readReserve passed). */
  reserve: ErgoBox;
  /** "erg" (default) or the reserve's token: `amount` is then raw token units. */
  denom?: Denomination;
  /** Token reserves: ERG change dust below 0.001 ERG that goes into the box (0 ≤ add < 0.001 ERG). */
  add?: bigint;
  /** The wallet's key: it pays and signs its own boxes; it need not own the reserve. */
  payer: Hex;
  /** Confirmed, unspent boxes at P2PK(payer). */
  inputs: ErgoBox[];
  /** What the reserve gains: at least 0.1 ERG. */
  amount: bigint;
  fee: bigint;
  height: number;
}

/** The unsigned top-up: inputs [reserve (#0 = 10, no proof), payer boxes…], outputs [reserve + amount, change?, fee].
 *  The reserve output keeps R4–R6 and R7 (when the reserve has it) byte for byte and drops any R8, R9 (l. 441–444 do
 *  not read them): a box padded to 4096 bytes would otherwise grow past MaxBoxSize. */
export function buildTopUp(t: TopUpInput): UnsignedTx {
  if (t.inputs.length === 0) throw new Error("a top-up needs at least one box of the payer");
  if ((t.denom ?? "erg") !== "erg") return buildTokenTopUp(t);
  if (t.amount < TOP_UP_MIN_NANOERG) throw new Error(`a top-up adds at least ${TOP_UP_MIN_NANOERG} nanoERG`);
  const h = outputHeight(t.height, [t.reserve, ...t.inputs]);
  const change = sum(t.inputs.map((b) => b.value)) - t.amount - t.fee;
  if (change < 0n) throw new Error("the boxes do not cover the amount and the fee");
  const r = t.reserve;
  return {
    inputs: [reserveInput(r, "topup"), ...t.inputs.map((b) => ({ boxId: b.boxId, extension: [] }))],
    dataInputs: [],
    outputs: [
      { value: r.value + t.amount, ergoTree: r.ergoTree, creationHeight: h, tokens: r.tokens.map((x) => ({ ...x })), registers: r.registers.slice(0, 4) },
      ...changeOutputs(t.payer, t.inputs, change, h),
      { value: t.fee, ergoTree: FEE_TREE_HEX, creationHeight: h, tokens: [], registers: [] },
    ],
  };
}

/** A token reserve's top-up: [reserve with the tokens added and its ERG (+ dust), change?, fee]; the payer's boxes pay
 *  the tokens and the fee; the change keeps every other token and the rest of this one. */
function buildTokenTopUp(t: TopUpInput): UnsignedTx {
  const r = t.reserve;
  const token = reserveTokenOf(t.denom!);
  if (!token || r.tokens.length !== 2 || r.tokens[1].tokenId !== token.id) throw new Error("the reserve does not hold this token");
  if (t.amount < token.min) throw new Error(`a top-up adds at least ${token.min} raw units of ${token.symbol}`);
  const add = t.add ?? 0n;
  if (add < 0n || add >= MIN_BOX_NANOERG) throw new Error("only change below 0.001 ERG goes into the reserve");
  const have = t.inputs.reduce((s, b) => s + b.tokens.reduce((x, k) => (k.tokenId === token.id ? x + k.amount : x), 0n), 0n);
  if (have < t.amount) throw new Error(`the boxes hold less than ${t.amount} of ${token.symbol}`);
  const h = outputHeight(t.height, [r, ...t.inputs]);
  const change = sum(t.inputs.map((b) => b.value)) - t.fee - add;
  if (change < 0n) throw new Error("the boxes do not cover the fee");
  const rest = tokensLess(t.inputs, token.id, t.amount);
  if ((change > 0n || rest.length > 0) && change < MIN_BOX_NANOERG) throw new Error(`change ${change} nanoERG is below ${MIN_BOX_NANOERG}`);
  return {
    inputs: [reserveInput(r, "topup"), ...t.inputs.map((b) => ({ boxId: b.boxId, extension: [] }))],
    dataInputs: [],
    outputs: [
      { value: r.value + add, ergoTree: r.ergoTree, creationHeight: h, tokens: [{ ...r.tokens[0] }, { tokenId: token.id, amount: r.tokens[1].amount + t.amount }], registers: r.registers.slice(0, 4) },
      ...(change > 0n ? [{ value: change, ergoTree: p2pkTree(t.payer), creationHeight: h, tokens: rest, registers: [] }] : []),
      { value: t.fee, ergoTree: FEE_TREE_HEX, creationHeight: h, tokens: [], registers: [] },
    ],
  };
}

export interface RefundStartInput {
  reserve: ErgoBox;
  owner: Hex;
  /** Boxes at P2PK(owner) that pay the fee: the reserve's value may not go down (l. 452). */
  inputs: ErgoBox[];
  fee: bigint;
  height: number;
  /** The new R7: the tip + REFUND_START_AHEAD. */
  refundHeight: bigint;
  /** Change below 0.001 ERG goes into the reserve (never to the miner): 0 ≤ add < 0.001 ERG. */
  add?: bigint;
}

/** The unsigned refund start: inputs [reserve (#0 = 20), owner boxes…], outputs [reserve with R7 set, change?, fee].
 *  Exactly R4–R6 byte for byte and the new R7; any R8, R9 are dropped (l. 449–456 ask only selfPreserved, R5 and an R7
 *  Long ≥ HEIGHT; keeping them could push a padded box past 4096 bytes once R7 grows). */
export function buildRefundStart(t: RefundStartInput): UnsignedTx {
  if (t.inputs.length === 0) throw new Error("a refund start needs a box of the owner for the miner fee");
  const add = t.add ?? 0n;
  if (add < 0n || add >= MIN_BOX_NANOERG) throw new Error("only change below 0.001 ERG goes into the reserve");
  const h = outputHeight(t.height, [t.reserve, ...t.inputs]);
  const change = sum(t.inputs.map((b) => b.value)) - t.fee - add;
  if (change < 0n) throw new Error("the boxes do not cover the fee");
  const r = t.reserve;
  return {
    inputs: [reserveInput(r, "refund-start"), ...t.inputs.map((b) => ({ boxId: b.boxId, extension: [] }))],
    dataInputs: [],
    outputs: [
      { value: r.value + add, ergoTree: r.ergoTree, creationHeight: h, tokens: r.tokens.map((x) => ({ ...x })), registers: [r.registers[0], r.registers[1], r.registers[2], encodeLong(t.refundHeight)] },
      ...changeOutputs(t.owner, t.inputs, change, h),
      { value: t.fee, ergoTree: FEE_TREE_HEX, creationHeight: h, tokens: [], registers: [] },
    ],
  };
}

export interface RefundCompleteInput {
  reserve: ErgoBox;
  owner: Hex;
  fee: bigint;
  height: number;
}

/** The unsigned completion: inputs [reserve (#0 = 30)], outputs [the reserve − fee with its NFT to P2PK(owner), fee]. */
export function buildRefundComplete(t: RefundCompleteInput): UnsignedTx {
  const r = t.reserve;
  const out = r.value - t.fee;
  if (out < MIN_BOX_NANOERG) throw new Error("the reserve holds too little to pay the miner fee and leave 0.001 ERG");
  const h = outputHeight(t.height, [r]);
  return {
    inputs: [reserveInput(r, "refund-end")],
    dataInputs: [],
    outputs: [
      { value: out, ergoTree: p2pkTree(t.owner), creationHeight: h, tokens: r.tokens.map((x) => ({ ...x })), registers: [] },
      { value: t.fee, ergoTree: FEE_TREE_HEX, creationHeight: h, tokens: [], registers: [] },
    ],
  };
}

// ─── L1: the structural checks before signing ──────────────────────────────────────────────────

export type ReserveActionRule =
  | "reserve" | "owner" | "refund-state" | "amount" | "fee" | "inputs" | "action-var" | "outputs"
  | "reserve-output" | "payout-output" | "change-output" | "fee-output" | "creation-height" | "totals" | "box-size";

class Refused extends Error {
  constructor(readonly rule: ReserveActionRule, message: string) {
    super(message);
  }
}

function run(fn: (refuse: (rule: ReserveActionRule, message: string) => never) => void): CheckResult<ReserveActionRule> {
  try {
    fn((rule, message) => { throw new Refused(rule, message); });
    return { ok: true };
  } catch (e) {
    if (e instanceof Refused) return { ok: false, rule: e.rule, message: e.message };
    throw e;
  }
}

export interface ReserveActionWant {
  kind: ReserveActionKind;
  /** The wallet's key: the payer of a top-up, the owner of a refund. */
  signer: Hex;
  /** The tip the transaction was built at (HEIGHT of the next block is tip + 1). */
  height: number;
  fee: bigint;
  /** Top-up: what the reserve gains. */
  amount?: bigint;
  /** Refund start: the R7 it sets. */
  refundHeight?: bigint;
  /** The reserve's denomination as the screen shows it: "erg" by default; a token reserve is refused otherwise. */
  denom?: Denomination;
  /** Token top-up: the ERG dust that goes into the box with it (0 ≤ add < 0.001 ERG). */
  add?: bigint;
}

/**
 * L1 for a top-up, a refund start or a completion: the reserve box is one the wallet acts on and in the right refund
 * state; the transaction spends exactly it (input 0, #0 the action, nothing else in its extension) and the signer's
 * own verified boxes; the outputs are exactly the layout above with the registers byte for byte (a top-up keeps
 * R4–R7, R7 absent stays absent; a refund start keeps R4–R6 and writes R7; neither keeps an R8 or R9), the fee exactly
 * 0.001 ERG (MINER_FEE_NANOERG), every token of the signer's boxes in its change, ERG in = ERG out, no data inputs,
 * every output at most 4096 bytes (MaxBoxSize).
 */
export function checkReserveAction(tx: UnsignedTx, inputs: readonly ErgoBox[], want: ReserveActionWant): CheckResult<ReserveActionRule> {
  return run((refuse) => {
    const reserve = inputs[0];
    if (!reserve) refuse("inputs", "no reserve input");
    const denom = want.denom ?? "erg";
    const read = readReserve(reserve, denom);
    if (!read.ok) refuse("reserve", read.message);
    const info = (read as { info: ReserveInfo }).info;
    const token = info.token;
    const own = p2pkTree(want.signer);
    if (want.fee !== MINER_FEE_NANOERG) refuse("fee", `the miner fee ${want.fee} is not ${MINER_FEE_NANOERG} nanoERG`);
    const add = want.add ?? 0n;
    if (add !== 0n && (!token || want.kind !== "topup")) refuse("amount", "only a token top-up adds change dust to the box this way");
    if (add < 0n || add >= MIN_BOX_NANOERG) refuse("amount", "the dust added to the box is not below 0.001 ERG");
    if (want.kind === "topup") {
      if (info.refundHeight !== 0n) refuse("refund-state", "a refund of this reserve has started: the wallet does not top it up");
      const min = token ? token.min : TOP_UP_MIN_NANOERG;
      if (want.amount === undefined || want.amount < min) refuse("amount", token ? `a top-up adds at least ${min} raw units of ${token.symbol}` : `a top-up adds at least ${TOP_UP_MIN_NANOERG} nanoERG`);
    } else {
      if (info.owner !== want.signer) refuse("owner", "only the reserve's owner starts or completes its refund");
      if (want.kind === "refund-start") {
        if (info.refundHeight !== 0n) refuse("refund-state", "a refund of this reserve has already started (it can start only once)");
        const r7 = want.refundHeight;
        if (r7 === undefined || r7 < BigInt(want.height + 1) || r7 > BigInt(want.height + REFUND_START_MAX_AHEAD)) refuse("refund-state", `R7 must be from ${want.height + 1} to ${want.height + REFUND_START_MAX_AHEAD}`);
      } else {
        const clock = refundClock(info.refundHeight, want.height);
        if (!clock) refuse("refund-state", "no refund of this reserve has started");
        if (!clock!.open) refuse("refund-state", `the refund completes from block ${clock!.unlockAt}; ${clock!.blocksLeft} blocks to go`);
      }
    }

    // inputs: the reserve first, with #0 only; then the signer's own boxes, ids verified, no extension
    if (tx.dataInputs.length !== 0) refuse("inputs", "no data inputs");
    if (tx.inputs.length !== inputs.length || tx.inputs.length === 0) refuse("inputs", "the inputs do not match the boxes");
    if (want.kind === "refund-end" && tx.inputs.length !== 1) refuse("inputs", "a completion spends only the reserve");
    if (want.kind !== "refund-end" && tx.inputs.length < 2) refuse("inputs", "the miner fee comes from the wallet's own boxes");
    tx.inputs.forEach((inp, i) => {
      if (inp.boxId !== inputs[i].boxId) refuse("inputs", `input ${i} is not box ${inputs[i].boxId}`);
      if (i === 0) {
        if (inp.extension.length !== 1 || inp.extension[0].key !== 0 || inp.extension[0].value !== actionVar(want.kind)) refuse("action-var", `the reserve input's extension is not exactly #0 = ${actionVar(want.kind)}`);
        return;
      }
      if (inp.extension.length !== 0) refuse("inputs", `input ${i} carries a context extension`);
      if (inputs[i].ergoTree !== own || !boxIdHolds(inputs[i])) refuse("inputs", `input ${i} is not a verified box at the wallet's own address`);
    });
    if (new Set(tx.inputs.map((i) => i.boxId)).size !== tx.inputs.length) refuse("inputs", "a box is spent twice");
    const ownBoxes = inputs.slice(1);
    // what the change must carry: every token of the wallet's boxes (a token top-up: less the amount added)
    const inTokens = token && want.kind === "topup" ? tokensLess(ownBoxes, token.id, want.amount!) : mergedTokens(ownBoxes);
    if (token && want.kind === "topup") {
      const have = ownBoxes.reduce((s, b) => s + b.tokens.reduce((x, k) => (k.tokenId === token.id ? x + k.amount : x), 0n), 0n);
      if (have < want.amount!) refuse("inputs", `the wallet's boxes hold less than ${want.amount} of ${token.symbol}`);
    }

    const outs = tx.outputs;
    const fee = outs[outs.length - 1];
    if (want.kind === "refund-end") {
      if (outs.length !== 2) refuse("outputs", `${outs.length} outputs; a completion has [everything to the owner, fee]`);
      const p = outs[0];
      const tokensOk = p.tokens.length === reserve.tokens.length && reserve.tokens.every((t, i) => p.tokens[i].tokenId === t.tokenId && p.tokens[i].amount === t.amount);
      if (p.ergoTree !== own || p.value !== reserve.value - want.fee || !tokensOk || p.registers.length !== 0) refuse("payout-output", "output 0 is not the whole reserve less the fee, with its NFT, to the owner's own address");
    } else {
      if (outs.length !== 2 && outs.length !== 3) refuse("outputs", `${outs.length} outputs; this action has [reserve, change?, fee]`);
      const r = outs[0];
      // the reserve's tokens after: an ERG reserve's NFT; a token reserve's NFT and its token (+ the amount on a top-up)
      const after = token && want.kind === "topup" ? [{ ...reserve.tokens[0] }, { tokenId: token.id, amount: reserve.tokens[1].amount + want.amount! }] : reserve.tokens;
      const tokensOk = sameTokenList(r.tokens, after);
      // a top-up keeps R4–R7 (no R7 stays no R7); a start keeps R4–R6 and writes R7 (index 3); R8, R9 are dropped
      const regs = want.kind === "topup" ? Math.min(4, reserve.registers.length) : 4;
      if (r.ergoTree !== reserveTreeOf(denom) || r.ergoTree !== reserve.ergoTree || !tokensOk || r.registers.length !== regs) refuse("reserve-output", `output 0 does not keep the reserve contract, its tokens and its registers R4–R${3 + regs}`);
      for (let i = 0; i < regs; i++) if ((want.kind === "topup" || i !== 3) && r.registers[i] !== reserve.registers[i]) refuse("reserve-output", `output 0 changes R${4 + i}`);
      if (want.kind === "topup" && token) {
        if (r.value !== reserve.value + add) refuse("reserve-output", `output 0 holds ${r.value} nanoERG; a token top-up keeps the reserve's ${reserve.value} (plus the dust ${add})`);
      } else if (want.kind === "topup") {
        if (r.value !== reserve.value + want.amount!) refuse("reserve-output", `output 0 holds ${r.value}; the reserve ${reserve.value} plus ${want.amount} is ${reserve.value + want.amount!}`);
      } else {
        if (r.registers[3] !== encodeLong(want.refundHeight!)) refuse("reserve-output", `output 0's R7 is not Long ${want.refundHeight}`);
        if (r.value < reserve.value || r.value - reserve.value >= MIN_BOX_NANOERG) refuse("reserve-output", "a refund start keeps the reserve's value (plus at most the change dust)");
      }
      const change = outs.length === 3 ? outs[1] : null;
      if (change) {
        const ok = change.tokens.length === inTokens.length && inTokens.every((t, i) => change.tokens[i].tokenId === t.tokenId && change.tokens[i].amount === t.amount);
        if (change.ergoTree !== own || change.value < MIN_BOX_NANOERG || !ok || change.registers.length !== 0) refuse("change-output", "output 1 is not the change to the wallet's own address with every token of its boxes");
      } else if (inTokens.length > 0) {
        refuse("change-output", "the wallet's boxes carry tokens and there is no change output: they would be burned");
      }
    }
    if (fee.ergoTree !== FEE_TREE_HEX || fee.value !== want.fee || fee.tokens.length !== 0 || fee.registers.length !== 0) refuse("fee-output", "the last output is not the token-free miner fee of 0.001 ERG");
    const big = oversizedOutput(outs);
    if (big) refuse("box-size", oversizedText(big));
    const at = outputHeight(want.height, inputs);
    for (const [i, o] of outs.entries()) if (o.creationHeight !== at) refuse("creation-height", `output ${i} is created at ${o.creationHeight}, not at ${at}`);
    if (sum(inputs.map((b) => b.value)) !== sum(outs.map((o) => o.value))) refuse("totals", "ERG in differs from ERG out");
    const tin = tokenTotalsOf(inputs.map((b) => b.tokens));
    const tout = tokenTotalsOf(outs.map((o) => o.tokens));
    if (tin.size !== tout.size || [...tin].some(([id, n]) => tout.get(id) !== n)) refuse("totals", "a token would be minted, burned or changed");
  });
}

// ─── signing ────────────────────────────────────────────────────────────────────────────────────

/**
 * Signs a reserve action with the wallet's key. Input 0 is the reserve: a top-up leaves its proof empty (the contract
 * asks no signature), a refund start or completion proves the owner's key (the contract reduces to proveDlog(owner),
 * the same proof a P2PK box takes). Every other input must be a verified box at P2PK(this key). Each proof is verified;
 * throws above the 16 KB broadcast limit, like signP2pkTransaction.
 */
export function signReserveAction(tx: UnsignedTx, inputs: readonly ErgoBox[], secret: Uint8Array, kind: ReserveActionKind, opts: ProveOptions = {}): { signed: SignedTx; txId: Hex; nodeJson: string } {
  const pk = publicKeyOf(secret);
  const pkHex = bytesToHex(pk);
  const own = p2pkTree(pkHex);
  if (inputs.length !== tx.inputs.length || inputs.length === 0) throw new Error("one box per input");
  const read = readAnyReserve(inputs[0]);
  if (!read.ok) throw new Error(`input 0 is not a reserve the wallet acts on: ${read.message}`);
  if (kind !== "topup" && read.info.owner !== pkHex) throw new Error("only the reserve's owner signs its refund");
  tx.inputs.forEach((inp, i) => {
    if (inputs[i].boxId !== inp.boxId) throw new Error(`input ${i} is not box ${inp.boxId}`);
    if (i === 0) {
      if (inp.extension.length !== 1 || inp.extension[0].key !== 0 || inp.extension[0].value !== actionVar(kind)) throw new Error("the reserve input's #0 is not this action");
      return;
    }
    if (inputs[i].ergoTree !== own || !boxIdHolds(inputs[i]) || inp.extension.length !== 0) throw new Error(`input ${i} is not a verified box at P2PK(this key)`);
  });
  const message = bytesToSign(tx);
  const prove = () => {
    const proof = proveDlog(message, secret, opts);
    if (!verifyDlog(pk, message, proof)) throw new Error("a proof does not verify");
    return bytesToHex(proof);
  };
  const signed: SignedTx = {
    inputs: tx.inputs.map((inp, i) => ({ ...inp, proof: i === 0 && kind === "topup" ? "" : prove() })),
    dataInputs: tx.dataInputs,
    outputs: tx.outputs,
  };
  const nodeJson = signedTxToNodeJson(signed);
  if (utf8Length(nodeJson) > BROADCAST_BODY_MAX_BYTES) throw new Error(`the signed transaction is ${utf8Length(nodeJson)} bytes of JSON, above the ${BROADCAST_BODY_MAX_BYTES}-byte broadcast limit: spend fewer boxes`);
  return { signed, txId: computeTxId(tx), nodeJson };
}

/** Verifies the proofs of a signed reserve action: an empty reserve proof for a top-up, the owner's otherwise. */
export function verifyReserveAction(tx: SignedTx, inputs: readonly ErgoBox[], kind: ReserveActionKind): boolean {
  const message = bytesToSign({ inputs: tx.inputs.map((i) => ({ boxId: i.boxId, extension: i.extension })), dataInputs: tx.dataInputs, outputs: tx.outputs });
  return tx.inputs.every((inp, i) => {
    const box = inputs[i];
    if (!box || box.boxId !== inp.boxId) return false;
    if (i === 0) {
      if (kind === "topup") return inp.proof === "";
      const read = readAnyReserve(box);
      return read.ok && verifyDlog(hexToBytes(read.info.owner), message, hexToBytes(inp.proof));
    }
    const pk = p2pkKeyOfTree(box.ergoTree);
    return pk !== null && verifyDlog(hexToBytes(pk), message, hexToBytes(inp.proof));
  });
}
