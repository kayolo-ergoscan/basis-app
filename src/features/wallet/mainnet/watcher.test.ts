// The journal watcher's foreign-spend check (money review P2-1, P2-2): every input, not only the first; large
// entries in turns of 10 per block. And when "Cancel" is offered for a refused transaction.
import { beforeEach, describe, expect, it } from "vitest";
import type { ChainBox } from "@/mainnet/net";
import type { JournalEntry, MainnetVault } from "@/mainnet/vault";
import { OUR_TRACKER, type TrackedReserve } from "@/chain/ours";
import { p2pkBox, reserveBox } from "@/mainnet/tx/testkit";
import { TOKEN_RESERVE_TREE_HEX } from "@/mainnet/tx";
import { MINTED_CHECK_MAX, forgetMinters, mintedAmong, minterOf, reserveRootOf, retireReserveOf, spentElsewhere, t1GateOf, trackedGateOf, trackedRefs } from "./data";
import { trackedAs, trustedNft } from "@/mainnet/flows";
import { ISSUER_A, R3_RESERVE_IN, T1, TEXT } from "@/mainnet/tx/fixtures/chain";
import { RESERVE_PAGES, createWalletNet } from "@/mainnet/net";
import { createServerClock } from "@/chain/ours/clock";
import type { RawAnswer } from "@/chain/ours/raw";
import { STUCK_COMPLETION_MS, canCancel, stuckCompletion } from "./send";

const id = (i: number) => i.toString(16).padStart(64, "0");
const TX = "ab".repeat(32);

function boxes(spent: Record<string, string | null>) {
  const asked: string[] = [];
  const box = async (boxId: string) => {
    asked.push(boxId);
    if (!(boxId in spent)) return { ok: false as const, problem: { kind: "not-found" as const, status: 404, reason: "", retryInMs: null, txId: null } };
    return { ok: true as const, value: { text: "", box: {} as ChainBox["box"], spentBy: spent[boxId] } };
  };
  return { box, asked };
}

describe("a stuck entry's inputs", () => {
  it("finds a foreign spend on any input; its own spend or an unspent box is no conflict", async () => {
    const e = { inputs: [id(1), id(2), id(3)], txId: TX };
    expect(await spentElsewhere(e, 100, boxes({ [id(1)]: null, [id(2)]: null, [id(3)]: "cd".repeat(32) }).box)).toBe(true);
    expect(await spentElsewhere(e, 100, boxes({ [id(1)]: TX, [id(2)]: null, [id(3)]: null }).box)).toBe(false);
    expect(await spentElsewhere(e, 100, boxes({}).box)).toBe(false); // unknown boxes prove nothing
  });

  it("checks at most 10 per block, a different 10 each block", async () => {
    const e = { inputs: Array.from({ length: 25 }, (_, i) => id(i)), txId: TX };
    const a = boxes({});
    await spentElsewhere(e, 1, a.box);
    const b = boxes({});
    await spentElsewhere(e, 2, b.box);
    expect(a.asked).toHaveLength(10);
    expect(b.asked).toHaveLength(10);
    expect(a.asked[0]).not.toBe(b.asked[0]);
    const seen = new Set<string>();
    for (let h = 0; h < 5; h++) { const c = boxes({}); await spentElsewhere(e, h, c.box); c.asked.forEach((x) => seen.add(x)); }
    expect(seen.size).toBe(25);
  });
});

describe("Cancel is offered", () => {
  const base = { id: "e1", kind: "withdraw", state: "signed", sendAttempts: 1, meta: { nodeRefused: true } } as unknown as JournalEntry;
  it("after the node refused the first broadcast (still signed) or a later one (sent), never before a send", () => {
    expect(canCancel(base, [])).toBe(true);
    expect(canCancel({ ...base, state: "sent" }, [])).toBe(true);
    expect(canCancel({ ...base, sendAttempts: 0 }, [])).toBe(false);
    expect(canCancel({ ...base, state: "mempool" }, [])).toBe(false);
    expect(canCancel({ ...base, meta: {} }, [])).toBe(false);
    expect(canCancel({ ...base, kind: "redeem" }, [])).toBe(false);
  });
  it("again only when its cancel failed or was abandoned", () => {
    const e = { ...base, meta: { nodeRefused: true, cancelledBy: "c1" } } as JournalEntry;
    const c = (state: string) => ({ id: "c1", state }) as unknown as JournalEntry;
    expect(canCancel(e, [c("sent")])).toBe(false);
    expect(canCancel(e, [c("failed")])).toBe(true);
    expect(canCancel(e, [c("abandoned")])).toBe(true);
  });
});

describe("a refused or unseen completion (review 1, item 3)", () => {
  const NOW = 1_800_000_000_000;
  const base = { id: "r1", kind: "refund-end", state: "sent", sendAttempts: 1, firstSendAt: NOW - 60_000, meta: {} } as unknown as JournalEntry;
  it("is stuck when the node refused it, or nobody saw it 10 blocks after the first send", () => {
    expect(stuckCompletion(base, NOW)).toBe(false);
    expect(stuckCompletion({ ...base, meta: { nodeRefused: true } }, NOW)).toBe(true);
    expect(stuckCompletion({ ...base, state: "signed", meta: { nodeRefused: true } }, NOW)).toBe(true);
    expect(stuckCompletion({ ...base, firstSendAt: NOW - STUCK_COMPLETION_MS - 1 }, NOW)).toBe(true);
  });
  it("never when it is in a mempool or a block, was never sent, or is another kind", () => {
    const old = { ...base, firstSendAt: NOW - 2 * STUCK_COMPLETION_MS, meta: { nodeRefused: true } };
    expect(stuckCompletion({ ...old, state: "mempool" }, NOW)).toBe(false);
    expect(stuckCompletion({ ...old, state: "confirmed" }, NOW)).toBe(false);
    expect(stuckCompletion({ ...old, sendAttempts: 0 }, NOW)).toBe(false);
    expect(stuckCompletion({ ...old, kind: "refund-start" }, NOW)).toBe(false);
  });
});

describe("retiring the T1 after a completed refund (review 2, coordinator's decision)", () => {
  const NFT = "9f".repeat(32);
  const t1 = { id: "t1", kind: "t1", state: "final", inputs: [NFT] } as unknown as JournalEntry;
  const done = { kind: "refund-end", state: "final", inclusionHeight: 1_000, meta: { nft: NFT, redeemed: false }, inputs: [] } as unknown as JournalEntry;
  const fake = (active: JournalEntry | null) => {
    const retired: string[] = [];
    const flags: (boolean | undefined)[] = [];
    const vault = { journal: { activeT1: async () => active, retireT1: async (id: string, o?: { redeemed?: boolean }) => { retired.push(id); flags.push(o?.redeemed); return active!; } } } as unknown as Pick<MainnetVault, "journal">;
    return { vault, retired, flags };
  };
  const p2pk = reserveBox(`02${"4a".repeat(32)}`, 1n, { nft: NFT, tree: `0008cd02${"4a".repeat(32)}` });
  const inReserve = reserveBox(`02${"4a".repeat(32)}`, 1n, { nft: NFT });
  const holder = (box: ChainBox["box"] | null) => async () => ({ ok: true as const, value: box ? { box, height: 1_000 } : null });
  it("once the T1's reserve NFT left the reserve contract by a completion 10 deep; a planted box does not block it", async () => {
    const a = fake(t1);
    // the reserve contract still holds the NFT, or the completion is 9 deep: not yet
    expect(await retireReserveOf(a.vault, "02", done, 1_009, holder(inReserve))).toBe(false);
    expect(await retireReserveOf(a.vault, "02", done, 1_008, holder(p2pk))).toBe(false);
    expect(a.retired).toEqual([]);
    // the NFT is at the owner's address now (or nowhere): retired; other reserve boxes at the key are not looked at
    expect(await retireReserveOf(a.vault, "02", done, 1_009, holder(p2pk))).toBe(true);
    expect(a.retired).toEqual(["t1"]);
    const b = fake(t1);
    expect(await retireReserveOf(b.vault, "02", done, 2_000, holder(null))).toBe(true);
  });
  it("a token reserve's completion retires that token's T1 (activeT1 asked in its denomination); the token contract still holding the NFT does not", async () => {
    const SIG = `token:${"03faf2cb329f2e90d6d23b58d91bbb6c046aa143261cc21f52fbe2824bfcbf04"}`;
    const askedIn: string[] = [];
    const retired: string[] = [];
    const vault = { journal: { activeT1: async (_p: string, d?: string) => { askedIn.push(d ?? "erg"); return d === SIG ? t1 : null; }, retireT1: async (x: string) => { retired.push(x); return t1; } } } as unknown as Pick<MainnetVault, "journal">;
    const tokenDone = { ...done, meta: { nft: NFT, denom: SIG, redeemed: false } } as unknown as JournalEntry;
    const inTokenReserve = reserveBox(`02${"4a".repeat(32)}`, 2_000_000n, { tree: TOKEN_RESERVE_TREE_HEX, tokens: [{ tokenId: NFT, amount: 1n }, { tokenId: SIG.slice(6), amount: 5n }] });
    expect(await retireReserveOf(vault, "02", tokenDone, 2_000, holder(inTokenReserve))).toBe(false);
    expect(await retireReserveOf(vault, "02", tokenDone, 2_000, holder(p2pk))).toBe(true);
    expect(askedIn).toEqual([SIG, SIG]);
    expect(retired).toEqual(["t1"]);
    // the same completion without its denomination asks the ERG T1, which is not there
    expect(await retireReserveOf(vault, "02", done, 2_000, holder(p2pk))).toBe(false);
  });
  it("round 9 (A1, N9): retires with whether the reserve paid notes, from the completion's meta or, for one signed before, from the box it spent", async () => {
    const a = fake(t1);
    expect(await retireReserveOf(a.vault, "02", { ...done, meta: { nft: NFT, redeemed: true } } as unknown as JournalEntry, 2_000, holder(p2pk))).toBe(true);
    expect(a.flags).toEqual([true]);
    // no meta.redeemed: the reserve box the completion spent (inputs[0]) tells it by its tree
    const paid = reserveBox(`02${"4a".repeat(32)}`, 1_000_000_000n, { nft: NFT, r5: R3_RESERVE_IN.registers[1] });
    const unpaid = reserveBox(`02${"4a".repeat(32)}`, 1_000_000_000n, { nft: NFT });
    const read = (b: ChainBox["box"]) => async () => ({ ok: true as const, value: { text: "", box: b, spentBy: "ee".repeat(32) } });
    const old = (b: ChainBox["box"]) => ({ ...done, meta: { nft: NFT }, inputs: [b.boxId] }) as unknown as JournalEntry;
    const b = fake(t1);
    expect(await retireReserveOf(b.vault, "02", old(paid), 2_000, holder(p2pk), read(paid))).toBe(true);
    expect(await retireReserveOf(b.vault, "02", old(unpaid), 2_000, holder(p2pk), read(unpaid))).toBe(true);
    expect(b.flags).toEqual([true, false]);
    // that box unread, not hashing to its id, or holding another NFT: not retired now (asked again next block)
    const c = fake(t1);
    const down = async () => ({ ok: false as const, problem: { kind: "network" as const, status: null, reason: "", retryInMs: null, txId: null } });
    expect(await retireReserveOf(c.vault, "02", old(paid), 2_000, holder(p2pk), down)).toBe(false);
    expect(await retireReserveOf(c.vault, "02", old(paid), 2_000, holder(p2pk), read({ ...paid, value: paid.value + 1n }))).toBe(false);
    const other = reserveBox(`02${"4a".repeat(32)}`, 1_000_000_000n, { nft: "8a".repeat(32) });
    expect(await retireReserveOf(c.vault, "02", old(other), 2_000, holder(p2pk), read(other))).toBe(false);
    expect(await retireReserveOf(c.vault, "02", { ...done, meta: { nft: NFT } } as unknown as JournalEntry, 2_000, holder(p2pk), read(paid))).toBe(false);
    expect(c.retired).toEqual([]);
  });

  it("never for a completion of another reserve, a failed read, or a T1 that is not final", async () => {
    expect(await retireReserveOf(fake(t1).vault, "02", { ...done, meta: { nft: "8a".repeat(32) } } as JournalEntry, 2_000, holder(p2pk))).toBe(false);
    expect(await retireReserveOf(fake(t1).vault, "02", done, 2_000, async () => ({ ok: false as const, problem: { kind: "network" as const, status: null, reason: "", retryInMs: null, txId: null } }))).toBe(false);
    const c = fake({ ...t1, state: "confirmed" } as JournalEntry);
    expect(await retireReserveOf(c.vault, "02", done, 2_000, holder(p2pk))).toBe(false);
    expect(c.retired).toEqual([]);
  });
});

describe("the tracker's reserves as reserve NFTs (review 2: the tracker names boxes; re-review P1-1: minted by the owner)", () => {
  const OWNER = `02${"4a".repeat(32)}`;
  const ATTACKER = `03${"6c".repeat(32)}`;
  // the boxes whose ids are the NFTs: where each was minted from (real ids: minterOf believes only a box that hashes
  // to its id, wallet-t3)
  const mint = (key: string, tx: string) => p2pkBox(key, 1_000_000n, { transactionId: tx.repeat(32) });
  const M_OWNER = mint(OWNER, "c1"), M_THEIRS = mint(`03${"5b".repeat(32)}`, "c2"), M_ATTACKER = mint(ATTACKER, "c3");
  const NFT = M_OWNER.boxId, PLANT = M_ATTACKER.boxId;
  const real = reserveBox(OWNER, 1_000_000_000n, { nft: NFT });
  const theirs = reserveBox(`03${"5b".repeat(32)}`, 1_000_000_000n, { nft: M_THEIRS.boxId });
  // P: a box under the reserve contract with R4 = the victim, its NFT minted from the attacker's own box
  const planted = reserveBox(OWNER, 1_000_000_000n, { nft: PLANT });
  const minted: Record<string, ChainBox["box"]> = { [NFT]: M_OWNER, [M_THEIRS.boxId]: M_THEIRS, [PLANT]: M_ATTACKER };
  const entry = (box: string, o: Partial<TrackedReserve> = {}): TrackedReserve =>
    ({ box, owner: OWNER, collateral: 1n, debt: 0n, nft: OUR_TRACKER.nft, token: null, updatedHeight: 1, updatedAt: 1, ratio: null, refundHeight: 0, pendingRedemption: 0n, ...o }) as TrackedReserve;
  const reader = (boxes: Record<string, ChainBox["box"]>, asked: string[] = []) => async (id: string) => {
    asked.push(id);
    return id in boxes ? { ok: true as const, value: { text: "", box: boxes[id], spentBy: null } } : { ok: false as const, problem: { kind: "not-found" as const, status: 404, reason: "", retryInMs: null, txId: null } };
  };
  beforeEach(() => forgetMinters());

  it("reads the NFT of the box the tracker names and checks that its owner minted it", async () => {
    const r = await trackedRefs([entry(real.boxId)], reader({ [real.boxId]: real, ...minted }));
    expect(r).toEqual({ ok: true, value: [{ box: real.boxId, owner: OWNER, nft: NFT, token: null, genuine: true }] });
  });

  it("a P minted from the attacker's box with R4 = the victim: named, not genuine, so never the victim's reserve", async () => {
    const r = await trackedRefs([entry(planted.boxId)], reader({ [planted.boxId]: planted, ...minted }));
    expect(r).toEqual({ ok: true, value: [{ box: planted.boxId, owner: OWNER, nft: PLANT, token: null, genuine: false }] });
    if (!r.ok) throw new Error("read");
    expect(trustedNft({ owner: OWNER, t1Nft: null, tracked: r.value })).toEqual({ ok: false, why: "unproven" });
    expect(trackedAs(OWNER, PLANT, r.value)).toBe(false);
    // next to the victim's own T1 it changes nothing
    expect(trustedNft({ owner: OWNER, t1Nft: NFT, tracked: r.value })).toEqual({ ok: true, nft: NFT });
  });

  it("the live-shaped reserve passes: its NFT is the id of the T1's first input, a box at the owner's P2PK", async () => {
    const nft = R3_RESERVE_IN.tokens[0].tokenId;
    const first = T1.v1.inputs[0];
    expect(first.boxId).toBe(nft);
    const r = await trackedRefs([entry(R3_RESERVE_IN.boxId, { owner: ISSUER_A })], reader({ [R3_RESERVE_IN.boxId]: R3_RESERVE_IN, [nft]: first as unknown as ChainBox["box"] }));
    expect(r).toEqual({ ok: true, value: [{ box: R3_RESERVE_IN.boxId, owner: ISSUER_A, nft, token: null, genuine: true }] });
  });

  it("no minting box on /v1 yet proves nothing either way (and is not remembered); a failed read is no answer; a known one is read once", async () => {
    expect(await minterOf(NFT, reader({}))).toEqual({ ok: true, value: undefined });
    expect(await trackedRefs([entry(real.boxId)], reader({ [real.boxId]: real }))).toMatchObject({ ok: true, value: [{ genuine: null }] });
    const asked: string[] = [];
    const boxes = reader({ [real.boxId]: real, ...minted }, asked);
    expect(await trackedRefs([entry(real.boxId)], boxes)).toMatchObject({ ok: true, value: [{ genuine: true }] });
    expect(await minterOf(NFT, boxes)).toEqual({ ok: true, value: OWNER });
    expect(asked.filter((x) => x === NFT)).toHaveLength(1);
    const down = async () => ({ ok: false as const, problem: { kind: "network" as const, status: null, reason: "", retryInMs: null, txId: null } });
    expect((await minterOf(M_THEIRS.boxId, down)).ok).toBe(false);
  });

  it("a minting box that does not hash to its id is a problem, not an answer, and is not remembered (wallet-t3)", async () => {
    // /v1 answers for the NFT's id with the victim's P2PK tree on someone else's box: never believed
    const forged = { ...M_ATTACKER, boxId: PLANT, ergoTree: `0008cd${OWNER}` };
    expect(await minterOf(PLANT, reader({ [PLANT]: forged }))).toMatchObject({ ok: false, problem: { kind: "shape" } });
    expect(await trackedRefs([entry(planted.boxId)], reader({ [planted.boxId]: planted, [PLANT]: forged }))).toMatchObject({ ok: false, problem: { kind: "shape" } });
    // an answer missing fields cannot be hashed: the same
    expect(await minterOf(PLANT, reader({ [PLANT]: { ergoTree: `0008cd${OWNER}` } as ChainBox["box"] }))).toMatchObject({ ok: false, problem: { kind: "shape" } });
    // the true box afterwards is read and believed
    expect(await minterOf(PLANT, reader(minted))).toEqual({ ok: true, value: ATTACKER });
  });

  it("leaves out another tracker's entry and a box that is not that owner's reserve; a failed read is no answer", async () => {
    const boxes = reader({ [real.boxId]: real, [theirs.boxId]: theirs, ...minted });
    expect(await trackedRefs([entry(real.boxId, { nft: "11".repeat(32) })], boxes)).toEqual({ ok: true, value: [] });
    expect(await trackedRefs([entry(theirs.boxId)], boxes)).toEqual({ ok: true, value: [] });
    expect((await trackedRefs([entry("77".repeat(32))], boxes)).ok).toBe(false);
  });

  it("T1 creation (wallet-t3 P2): any ERG reserve the tracker lists for the key stops it, the own one told apart; then the chain", async () => {
    const ok = <T,>(value: T) => ({ ok: true as const, value });
    const at = (b: typeof real) => ({ box: b, height: 1 });
    const world = (list: TrackedReserve[], chain: (typeof real)[] = [], asked: string[] = []) => ({
      reservesOf: async () => ok(list),
      reservesOnChain: async () => ok({ boxes: chain.map(at), complete: true }),
      box: reader({ [real.boxId]: real, [planted.boxId]: planted, [theirs.boxId]: theirs, ...minted }, asked),
    });
    // nothing listed, or only a token reserve of the key: free, and no box is read
    const asked: string[] = [];
    expect(await t1GateOf(OWNER, undefined, world([], [], asked))).toEqual({ ok: true, value: { k: "none" } });
    expect(await t1GateOf(OWNER, undefined, world([entry(real.boxId, { token: "11".repeat(32) })], [], asked))).toEqual({ ok: true, value: { k: "none" } });
    expect(asked).toEqual([]);
    // the own one (this key minted its NFT), next to a planted one listed first
    expect(await t1GateOf(OWNER, undefined, world([entry(planted.boxId), entry(real.boxId)]))).toEqual({ ok: true, value: { k: "own", r: entry(real.boxId) } });
    // the planted one alone: stops the T1 all the same, as a reserve this wallet cannot prove
    expect(await t1GateOf(OWNER, undefined, world([entry(planted.boxId)]))).toEqual({ ok: true, value: { k: "unproven", rs: [entry(planted.boxId)] } });
    expect(await trackedGateOf(OWNER, undefined, world([entry(planted.boxId)]))).toEqual({ ok: true, value: { k: "unproven", rs: [entry(planted.boxId)] } });
    // a box that does not read as this key's reserve (another owner's box, another tracker's entry): stops it too
    expect(await t1GateOf(OWNER, undefined, world([entry(theirs.boxId)]))).toMatchObject({ ok: true, value: { k: "unproven" } });
    expect(await t1GateOf(OWNER, undefined, world([entry(real.boxId, { nft: "11".repeat(32) })]))).toMatchObject({ ok: true, value: { k: "unproven" } });
    // the tracker lists nothing: a reserve this key minted at the key on chain stops it; planted boxes there do not
    expect(await t1GateOf(OWNER, undefined, world([], [planted, real]))).toEqual({ ok: true, value: { k: "chain" } });
    expect(await t1GateOf(OWNER, undefined, world([], [planted, planted]))).toEqual({ ok: true, value: { k: "none" } });
    expect(await trackedGateOf(OWNER, undefined, world([], [real]))).toEqual({ ok: true, value: { k: "none" } });
    // /v1 has not got the minting box yet: not checked yet (calm), not planted; a T1 still stops
    forgetMinters();
    const lag = { ...world([entry(real.boxId)]), box: reader({ [real.boxId]: real }) };
    expect(await t1GateOf(OWNER, undefined, lag)).toEqual({ ok: true, value: { k: "unchecked", rs: [entry(real.boxId)] } });
    // a tracked box /v1 cannot find is one entry not checked yet; the others still show (wallet-t3 LOW-3)
    const gone = "77".repeat(32);
    expect(await t1GateOf(OWNER, undefined, world([entry(gone)]))).toEqual({ ok: true, value: { k: "unchecked", rs: [entry(gone)] } });
    expect(await t1GateOf(OWNER, undefined, world([entry(gone), entry(real.boxId)]))).toEqual({ ok: true, value: { k: "own", r: entry(real.boxId) } });
    expect(await t1GateOf(OWNER, undefined, world([entry(gone), entry(planted.boxId)]))).toEqual({ ok: true, value: { k: "unproven", rs: [entry(planted.boxId)] } });
    // the tracker or the chain unread: no answer (prepare() stops on it)
    const down = async () => ({ ok: false as const, problem: { kind: "network" as const, status: null, reason: "", retryInMs: null, txId: null } });
    expect((await t1GateOf(OWNER, undefined, { ...world([]), reservesOf: down })).ok).toBe(false);
    expect((await t1GateOf(OWNER, undefined, { ...world([]), reservesOnChain: down })).ok).toBe(false);
    // a box read that fails (not "not found") is the whole answer's
    expect((await t1GateOf(OWNER, undefined, { ...world([entry(real.boxId)]), box: down })).ok).toBe(false);
  });

  it("token reserves: the SigUSD gate counts only SigUSD entries and token-contract boxes; an ERG reserve never blocks it, nor the other way round", async () => {
    const SIG = "03faf2cb329f2e90d6d23b58d91bbb6c046aa143261cc21f52fbe2824bfcbf04";
    const sigReal = reserveBox(OWNER, 2_000_000n, { tree: TOKEN_RESERVE_TREE_HEX, tokens: [{ tokenId: NFT, amount: 1n }, { tokenId: SIG, amount: 500n }] });
    const ok = <T,>(value: T) => ({ ok: true as const, value });
    const asked: { denom?: string }[] = [];
    const world = (list: TrackedReserve[], chain: (typeof real)[] = []) => ({
      reservesOf: async () => ok(list),
      reservesOnChain: async (_pk: string, o?: { denom?: string }) => { asked.push({ denom: o?.denom }); return ok({ boxes: chain.map((b) => ({ box: b, height: 1 })), complete: true }); },
      box: reader({ [real.boxId]: real, [sigReal.boxId]: sigReal, ...minted }),
    });
    // the tracker lists the key's ERG reserve: the SigUSD gate is free, the ERG gate is not
    expect(await t1GateOf(OWNER, undefined, world([entry(real.boxId)]), SIG)).toEqual({ ok: true, value: { k: "none" } });
    expect(asked).toEqual([{ denom: `token:${SIG}` }]);
    expect(await t1GateOf(OWNER, undefined, world([entry(real.boxId)]))).toMatchObject({ ok: true, value: { k: "own" } });
    // the tracker lists the SigUSD reserve: read in SigUSD, it is the key's own; the ERG gate is free
    const sigEntry = entry(sigReal.boxId, { token: SIG, collateral: 500n });
    expect(await trackedGateOf(OWNER, undefined, world([sigEntry]), SIG)).toEqual({ ok: true, value: { k: "own", r: sigEntry } });
    expect(await t1GateOf(OWNER, undefined, world([sigEntry]))).toEqual({ ok: true, value: { k: "none" } });
    // an ERG-contract box named as a SigUSD reserve does not read as one: not the key's own SigUSD reserve
    expect(await trackedGateOf(OWNER, undefined, world([entry(real.boxId, { token: SIG })]), SIG)).toMatchObject({ ok: true, value: { k: "unproven" } });
    // a token the wallet does not know: its entries are left out of the refs (never read as ERG)
    expect(await trackedRefs([entry(sigReal.boxId, { token: "ee".repeat(32) })], reader({ [sigReal.boxId]: sigReal, ...minted }))).toEqual({ ok: true, value: [] });
    // the chain shows a SigUSD reserve this key minted that the tracker does not list yet
    expect(await t1GateOf(OWNER, undefined, world([], [sigReal]), SIG)).toEqual({ ok: true, value: { k: "chain" } });
    expect(await t1GateOf(OWNER, undefined, world([], [sigReal]))).toEqual({ ok: true, value: { k: "none" } }); // read as ERG it is no reserve
  });

  it("T1 creation: only a reserve this key minted counts; planted boxes, even many, do not block", async () => {
    const at = (b: typeof real) => ({ box: b, height: 1 });
    expect(await mintedAmong([at(planted), at(planted)], OWNER, reader(minted))).toEqual({ ok: true, value: { k: "none" } });
    expect(await mintedAmong([at(planted), at(real)], OWNER, reader(minted))).toEqual({ ok: true, value: { k: "mine" } });
    expect(await mintedAmong([at(theirs)], OWNER, reader(minted))).toEqual({ ok: true, value: { k: "none" } });
    // a flood of planted boxes, each minted from one of the attacker's boxes: MINTED_CHECK_MAX read per call, and the
    // rest is "incomplete", never "none" (round 9, BA-04); asked again, it goes on past what it learnt
    const mints = Array.from({ length: 40 }, (_, i) => p2pkBox(ATTACKER, 1_000_000n, { transactionId: "c4".repeat(32), index: i }));
    const flood = mints.map((m) => at(reserveBox(OWNER, 1_000_000_000n, { nft: m.boxId })));
    const asked: string[] = [];
    const known = reader(Object.fromEntries(mints.map((m) => [m.boxId, m])), asked);
    expect(MINTED_CHECK_MAX).toBe(25);
    expect(await mintedAmong(flood, OWNER, known)).toEqual({ ok: true, value: { k: "incomplete", boxes: flood.slice(MINTED_CHECK_MAX).map((b) => b.box.boxId) } });
    expect(asked.length).toBe(MINTED_CHECK_MAX);
    expect(await mintedAmong(flood, OWNER, known)).toEqual({ ok: true, value: { k: "none" } });
    expect(asked.length).toBe(40);
    // the key's own reserve hidden behind the flood: not "none" before it is reached, "mine" once it is
    forgetMinters();
    const hidden = [...flood, at(real)];
    const all = reader({ ...Object.fromEntries(mints.map((m) => [m.boxId, m])), ...minted });
    expect(await mintedAmong(hidden, OWNER, all)).toMatchObject({ ok: true, value: { k: "incomplete" } });
    expect(await mintedAmong(hidden, OWNER, all)).toEqual({ ok: true, value: { k: "mine" } });
  });

  it("T1 creation (round 9, BA-04): boxes at the key it did not check never clear the gate; a listing cut short only warns", async () => {
    const at = (b: typeof real) => ({ box: b, height: 1 });
    const world = (boxes: { box: typeof real; height: number }[], complete: boolean, box = reader(minted)) => ({
      reservesOf: async () => ({ ok: true as const, value: [] }),
      reservesOnChain: async () => ({ ok: true as const, value: { boxes, complete } }),
      box,
    }) as unknown as Parameters<typeof t1GateOf>[2];
    expect(await t1GateOf(OWNER, undefined, world([at(planted)], true))).toEqual({ ok: true, value: { k: "none" } });
    // the template-wide listing was longer than the wallet reads (anyone can lengthen it): a warning, not a stop
    // (round 9 review, item 2); every box at the key in what was read was checked
    expect(await t1GateOf(OWNER, undefined, world([at(planted)], false))).toEqual({ ok: true, value: { k: "none", partial: true } });
    expect(await t1GateOf(OWNER, undefined, world([], false))).toEqual({ ok: true, value: { k: "none", partial: true } });
    // an own reserve found in what was read still says so
    expect(await t1GateOf(OWNER, undefined, world([at(planted), at(real)], false))).toEqual({ ok: true, value: { k: "chain" } });
    forgetMinters();
    const mints = Array.from({ length: MINTED_CHECK_MAX + 2 }, (_, i) => p2pkBox(ATTACKER, 1_000_000n, { transactionId: "c5".repeat(32), index: i }));
    const flood = mints.map((m) => at(reserveBox(OWNER, 1_000_000_000n, { nft: m.boxId })));
    expect(await t1GateOf(OWNER, undefined, world(flood, true, reader(Object.fromEntries(mints.map((m) => [m.boxId, m])))))).toEqual({ ok: true, value: { k: "incomplete-chain", boxes: flood.slice(MINTED_CHECK_MAX).map((b) => b.box.boxId) } });
    // the key's own part not checked to its end stops a T1 whether the listing was complete or not
    forgetMinters();
    expect(await t1GateOf(OWNER, undefined, world(flood, false, reader(Object.fromEntries(mints.map((m) => [m.boxId, m])))))).toMatchObject({ ok: true, value: { k: "incomplete-chain" } });
  });

  it("T1 creation (round 9 review, item 2): 501 foreign boxes under the template, the key's own part complete: not blocked", async () => {
    // the real /v1 reader over pages of another key's reserve (ISSUER_A's), 50 a page, always «hasMore»: more than
    // RESERVE_PAGES × 50 = 500 boxes; none at OWNER's key, so its own part is complete while the listing is not
    const foreign = TEXT.r3ReserveIn.replace(/"spentTransactionId":"[0-9a-f]{64}"/, `"spentTransactionId":null`);
    const page = `{"items":[${Array.from({ length: 50 }, () => foreign).join(",")}],"total":501,"offset":0,"limit":50,"hasMore":true,"nextCursor":null,"source":"indexer"}`;
    const routes: string[] = [];
    const raw = async (route: string): Promise<RawAnswer> => {
      routes.push(route);
      return route.startsWith("/boxes/unspent/byErgoTreeTemplateHash/") ? { ok: true, status: 200, text: page, retryAfterMs: null, sentAt: 0, receivedAt: 1 } : { ok: true, status: 404, text: "{}", retryAfterMs: null, sentAt: 0, receivedAt: 1 };
    };
    const v1 = createWalletNet({ tracker: { raw, clock: createServerClock() }, v1: { raw } });
    const listing = await v1.reservesOnChain(OWNER);
    expect(listing).toEqual({ ok: true, value: { boxes: [], complete: false } });
    expect(routes).toHaveLength(RESERVE_PAGES);
    expect(OWNER).not.toBe(ISSUER_A);
    const gate = await t1GateOf(OWNER, undefined, { reservesOf: async () => ({ ok: true as const, value: [] }), reservesOnChain: v1.reservesOnChain, box: v1.box });
    expect(gate).toEqual({ ok: true, value: { k: "none", partial: true } });
    // the screen's rule (Reserve.tsx prepare): only "none" lets a T1 on, and a partial "none" is one
    expect(gate.ok && gate.value.k).toBe("none");
    // the same listing read for the key that owns those boxes: they are its boxes, and the gate goes on to check them
    const own = await v1.reservesOnChain(ISSUER_A);
    expect(own.ok && own.value.complete).toBe(false);
    expect(own.ok && own.value.boxes[0].box.boxId).toBe(R3_RESERVE_IN.boxId);
  });

  it("round 9 (A3): a tracked reserve is genuine only when its first box started as a reserve must; the wallet reads that box itself", async () => {
    // the minting box, spent by the transaction that made the reserve's first box
    const MINT_TX = "c1".repeat(32);
    const spentMint = (b: ChainBox["box"], tx: string | null) => async (id: string) =>
      id === b.boxId ? { ok: true as const, value: { text: "", box: b, spentBy: tx } } : id === real.boxId ? { ok: true as const, value: { text: "", box: real, spentBy: null } } : { ok: false as const, problem: { kind: "not-found" as const, status: 404, reason: "", retryInMs: null, txId: null } };
    const outs = (first: ChainBox["box"] | null) => async (tx: string) => ({ ok: true as const, value: tx === MINT_TX && first ? [first] : null });
    const clean = reserveBox(OWNER, 1_000_000_000n, { nft: NFT, transactionId: MINT_TX });
    const filled = reserveBox(OWNER, 1_000_000_000n, { nft: NFT, transactionId: MINT_TX, r5: R3_RESERVE_IN.registers[1] });
    const refunding = reserveBox(OWNER, 1_000_000_000n, { nft: NFT, transactionId: MINT_TX, r7: 1_000n });
    expect(await trackedRefs([entry(real.boxId)], spentMint(M_OWNER, MINT_TX), outs(clean))).toEqual({ ok: true, value: [{ box: real.boxId, owner: OWNER, nft: NFT, token: null, genuine: true }] });
    forgetMinters();
    expect(await trackedRefs([entry(real.boxId)], spentMint(M_OWNER, MINT_TX), outs(filled))).toMatchObject({ ok: true, value: [{ genuine: false }] });
    forgetMinters();
    expect(await trackedRefs([entry(real.boxId)], spentMint(M_OWNER, MINT_TX), outs(refunding))).toMatchObject({ ok: true, value: [{ genuine: false }] });
    // the minting transaction not in a block on /v1 yet, or the minting box not spent yet: unknown (null), not remembered
    forgetMinters();
    expect(await trackedRefs([entry(real.boxId)], spentMint(M_OWNER, MINT_TX), outs(null))).toMatchObject({ ok: true, value: [{ genuine: null }] });
    expect(await trackedRefs([entry(real.boxId)], spentMint(M_OWNER, MINT_TX), outs(clean))).toMatchObject({ ok: true, value: [{ genuine: true }] });
    forgetMinters();
    expect(await reserveRootOf(NFT, "erg", { box: spentMint(M_OWNER, null), txOutputs: outs(clean) })).toEqual({ ok: true, value: null });
    // a transaction without the NFT in its outputs is a problem, not an answer
    forgetMinters();
    expect(await reserveRootOf(NFT, "erg", { box: spentMint(M_OWNER, MINT_TX), txOutputs: async () => ({ ok: true as const, value: [planted] }) })).toMatchObject({ ok: false, problem: { kind: "shape" } });
    // an answer is remembered for the tab: one read of each
    forgetMinters();
    let reads = 0;
    const counted = async (tx: string) => { reads++; return outs(filled)(tx); };
    expect(await reserveRootOf(NFT, "erg", { box: spentMint(M_OWNER, MINT_TX), txOutputs: counted })).toMatchObject({ ok: true, value: { k: "unclean", rule: "root-tree" } });
    expect(await reserveRootOf(NFT, "erg", { box: spentMint(M_OWNER, MINT_TX), txOutputs: counted })).toMatchObject({ ok: true, value: { k: "unclean", rule: "root-tree" } });
    expect(reads).toBe(1);
    // the gate: an own-looking reserve whose first box was filled is not "own"; it blocks a T1 as "unproven"
    forgetMinters();
    const gateWorld = { reservesOf: async () => ({ ok: true as const, value: [entry(real.boxId)] }), box: spentMint(M_OWNER, MINT_TX), txOutputs: outs(filled) };
    expect(await trackedGateOf(OWNER, undefined, gateWorld)).toEqual({ ok: true, value: { k: "unproven", rs: [entry(real.boxId)] } });
  });

  it("the live-shaped reserve's first box is the T1's output 0, as a reserve must start (A3)", async () => {
    const nft = R3_RESERVE_IN.tokens[0].tokenId;
    const first = T1.v1.inputs[0] as unknown as ChainBox["box"];
    const box = async (id: string) => id === nft ? { ok: true as const, value: { text: "", box: first, spentBy: T1.v1.id } } : { ok: false as const, problem: { kind: "not-found" as const, status: 404, reason: "", retryInMs: null, txId: null } };
    const txOutputs = async (tx: string) => ({ ok: true as const, value: tx === T1.v1.id ? (T1.v1.outputs as unknown as ChainBox["box"][]) : null });
    expect(await reserveRootOf(nft, "erg", { box, txOutputs })).toEqual({ ok: true, value: { k: "clean" } });
  });

  it("T1 creation (wallet-t3 LOW-4): a box at the key whose minting box /v1 does not have yet may be the key's own: unchecked, it stops a T1", async () => {
    const at = (b: typeof real) => ({ box: b, height: 1 });
    const lagging = { [PLANT]: M_ATTACKER }; // the real reserve's minting box is not indexed yet
    expect(await mintedAmong([at(planted), at(real)], OWNER, reader(lagging))).toEqual({ ok: true, value: { k: "unchecked", boxes: [real.boxId] } });
    // the own one wins once it is known; a known planted one is still not counted
    expect(await mintedAmong([at(real), at(real)], OWNER, reader(minted))).toEqual({ ok: true, value: { k: "mine" } });
    forgetMinters();
    const world = (box: (id: string) => Promise<unknown>) => ({
      reservesOf: async () => ({ ok: true as const, value: [] }),
      reservesOnChain: async () => ({ ok: true as const, value: { boxes: [at(planted), at(real)], complete: true } }),
      box,
    }) as unknown as Parameters<typeof t1GateOf>[2];
    expect(await t1GateOf(OWNER, undefined, world(reader(lagging)))).toEqual({ ok: true, value: { k: "unchecked-chain", boxes: [real.boxId] } });
    forgetMinters();
    expect(await t1GateOf(OWNER, undefined, world(reader(minted)))).toEqual({ ok: true, value: { k: "chain" } });
  });
});
