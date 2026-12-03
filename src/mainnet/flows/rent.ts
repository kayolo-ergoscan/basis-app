// Storage rent (round 9; advisory BA-01.2, and wider: it is about every reserve, ERG ones too). Ergo lets a miner
// charge a box that has not moved for STORAGE_PERIOD_BLOCKS (≈ 4 years, counted from the box's creation height) a fee of
// storageFeeFactor × its size in bytes. A box holding more ERG than that fee pays it and must be made again exactly as it
// was (the same contract, tokens and registers, a new creation height); a box holding that much or less may be taken
// whole: for a reserve, its collateral and its NFT with it. Any spend makes a new box with a new creation height, so a
// top-up, a redemption or a refund start restarts the 4 years.
//
// Constants, checked on 3 Dec 2026 against the Ergo 6.0.8 node jar (ergo-core classes, read offline):
// Constants.StoragePeriod = 4 × 365 × 24 × 30 = 1 051 200 blocks; Parameters.StorageFeeFactorDefault = 1 250 000
// nanoERG per byte, which is mainnet's value today (node /info "storageFeeFactor"; miners may vote it, at most
// to StorageFeeFactorMax = 2 500 000). ErgoInterpreter computes the fee as storageFeeFactor × box.bytes.length, an Int
// product: storageFeeOf mirrors it (a box above 1 717 bytes would wrap; ours are far below).
import { serializeBox, type ErgoBox } from "../tx";

/** Blocks a box may stay unmoved before the network lets a miner charge it (ergo-core Constants.StoragePeriod). */
export const STORAGE_PERIOD_BLOCKS = 4 * 365 * 24 * 30;
/** nanoERG per byte per storage period (Parameters.StorageFeeFactorDefault; mainnet's value today). */
export const STORAGE_FEE_FACTOR = 1_250_000;
/** Within this many blocks (≈ 1 year) of the first possible charge the warning is an alarm. */
export const RENT_SOON_BLOCKS = 365 * 24 * 30;

/** The fee one charge takes from a box of `bytes` bytes, as the node computes it (Int × Int, 32-bit). */
export function storageFeeOf(bytes: number, factor: number = STORAGE_FEE_FACTOR): bigint {
  return BigInt(Math.imul(factor | 0, bytes | 0));
}

export interface BoxRent {
  /** The box's serialized size. */
  bytes: number;
  /** What one charge takes. */
  fee: bigint;
  /** The box's creation height: the clock starts there. */
  createdAt: number;
  /** The first block at which a miner may charge it. */
  eligibleAt: number;
  /** Blocks from the tip until then (0: it may be charged now); null without a tip. */
  blocksLeft: number | null;
  /** The box holds no more ERG than the fee: a charge may take the whole box, tokens included. */
  whole: boolean;
  /** ERG the box lacks for a charge to take only the fee (0 when it has enough). */
  short: bigint;
  /** "far", "soon" (within RENT_SOON_BLOCKS) or "now" (may be charged already); "far" without a tip. */
  due: "far" | "soon" | "now";
}

/** The storage rent of one box: what a charge takes, from which block, and whether it would take the whole box. */
export function boxRent(box: Omit<ErgoBox, "boxId">, tip: number | null, factor: number = STORAGE_FEE_FACTOR): BoxRent {
  const bytes = serializeBox(box).length;
  const fee = storageFeeOf(bytes, factor);
  const eligibleAt = box.creationHeight + STORAGE_PERIOD_BLOCKS;
  const blocksLeft = tip === null ? null : Math.max(0, eligibleAt - tip);
  const whole = box.value - fee <= 0n;
  const due = blocksLeft === null ? "far" : blocksLeft === 0 ? "now" : blocksLeft <= RENT_SOON_BLOCKS ? "soon" : "far";
  return { bytes, fee, createdAt: box.creationHeight, eligibleAt, blocksLeft, whole, short: whole ? fee - box.value + 1n : 0n, due };
}
