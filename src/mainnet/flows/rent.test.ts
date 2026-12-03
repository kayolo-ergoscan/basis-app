// Storage rent of reserve boxes (round 9; advisory BA-01.2, wider): the fee the node would charge, when, and whether a
// charge could take the whole box. The constants are the ones read from the Ergo 6.0.8 jar (rent.ts header).
import { describe, expect, it } from "vitest";
import { TOKEN_RESERVE_TREE_HEX, serializeBox } from "../tx";
import { R3_RESERVE_IN, T1 } from "../tx/fixtures/chain";
import { reserveBox } from "../tx/testkit";
import { RENT_SOON_BLOCKS, STORAGE_FEE_FACTOR, STORAGE_PERIOD_BLOCKS, boxRent, storageFeeOf } from "./rent";

const ERG = 1_000_000_000n;
const OWNER = `02${"4a".repeat(32)}`;

describe("storage rent", () => {
  it("uses Ergo's constants: 1 051 200 blocks, 1 250 000 nanoERG a byte", () => {
    expect(STORAGE_PERIOD_BLOCKS).toBe(1_051_200);
    expect(STORAGE_FEE_FACTOR).toBe(1_250_000);
    expect(RENT_SOON_BLOCKS).toBe(262_800);
  });

  it("computes the fee as the node does: factor × bytes in 32-bit Int (it would wrap above 1 717 bytes)", () => {
    expect(storageFeeOf(950)).toBe(1_187_500_000n);
    expect(storageFeeOf(1_717)).toBe(2_146_250_000n);
    expect(storageFeeOf(1_718)).toBe(BigInt((1_250_000 * 1_718) | 0));
    expect(storageFeeOf(1_718)).toBeLessThan(0n);
  });

  it("a live reserve box of ≈ 1 ERG or less may be taken whole; the T1's box is the size the advisory names", () => {
    const first = T1.v1.outputs[0];
    const r = boxRent(first, first.creationHeight);
    expect(r.bytes).toBe(serializeBox(first).length);
    expect(r.bytes).toBeGreaterThan(800);
    expect(r.bytes).toBeLessThan(1_100);
    expect(r.fee).toBe(BigInt(r.bytes) * 1_250_000n);
    expect(r.eligibleAt).toBe(first.creationHeight + STORAGE_PERIOD_BLOCKS);
    expect(r.blocksLeft).toBe(STORAGE_PERIOD_BLOCKS);
    expect(r.due).toBe("far");
    expect(r.whole).toBe(first.value <= r.fee);
    // the chain's reserve with a tree (R3's input): the same rule
    const r3 = boxRent(R3_RESERVE_IN, null);
    expect(r3.blocksLeft).toBeNull();
    expect(r3.due).toBe("far");
  });

  it("whole and short: a box holding no more than the fee; enough ERG makes a charge take only the fee", () => {
    const small = reserveBox(OWNER, 500_000_000n, { creationHeight: 1_000_000 });
    const r = boxRent(small, 1_000_000);
    expect(r.whole).toBe(true);
    expect(r.short).toBe(r.fee - 500_000_000n + 1n);
    const exactly = reserveBox(OWNER, r.fee, { creationHeight: 1_000_000 });
    expect(boxRent(exactly, 1_000_000)).toMatchObject({ whole: true, short: 1n });
    const rich = reserveBox(OWNER, 5n * ERG, { creationHeight: 1_000_000 });
    expect(boxRent(rich, 1_000_000)).toMatchObject({ whole: false, short: 0n });
    // a token reserve's box keeps a few milli-ERG beside its tokens: always at stake whole
    const tok = reserveBox(OWNER, 2_000_000n, { tree: TOKEN_RESERVE_TREE_HEX, tokens: [{ tokenId: "9f".repeat(32), amount: 1n }, { tokenId: "03".repeat(32), amount: 500n }] });
    expect(boxRent(tok, null).whole).toBe(true);
  });

  it("the clock: far, soon (within a year), now (charge possible); a new box starts it again", () => {
    const b = reserveBox(OWNER, ERG, { creationHeight: 1_000_000 });
    const at = 1_000_000 + STORAGE_PERIOD_BLOCKS;
    expect(boxRent(b, at - RENT_SOON_BLOCKS - 1)).toMatchObject({ due: "far", blocksLeft: RENT_SOON_BLOCKS + 1 });
    expect(boxRent(b, at - RENT_SOON_BLOCKS)).toMatchObject({ due: "soon", blocksLeft: RENT_SOON_BLOCKS });
    expect(boxRent(b, at - 1)).toMatchObject({ due: "soon", blocksLeft: 1 });
    expect(boxRent(b, at)).toMatchObject({ due: "now", blocksLeft: 0 });
    expect(boxRent(b, at + 500)).toMatchObject({ due: "now", blocksLeft: 0 });
    // the same reserve made again at the tip (a top-up): the full period from there
    const moved = reserveBox(OWNER, ERG + 100_000_000n, { creationHeight: at + 500 });
    expect(boxRent(moved, at + 500)).toMatchObject({ due: "far", blocksLeft: STORAGE_PERIOD_BLOCKS, eligibleAt: at + 500 + STORAGE_PERIOD_BLOCKS });
  });
});
