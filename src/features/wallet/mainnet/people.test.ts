// The wallet by people (people.ts): the two sums on Home and what each reads as when something is missing: a figure that
// was not read is never 0 and never whole.
import { describe, expect, it } from "vitest";
import { bigToBytes, bytesToHex } from "@/protocol/bytes";
import { keyPairFromSecret } from "@/protocol/keys";
import { TRACKER_NFT, WALLET_DENOMS, noteMessage, signBasis, tokenIdOf, type Denomination } from "@/mainnet/tx";
import { REDEEM_MIN, WATCH_POLLED, type NoteView, type WatchedIssuer } from "@/mainnet/flows";
import type { JournalEntry } from "@/mainnet/vault";
import type { TrackedReserve } from "@/chain/ours";
import { localProblem } from "@/mainnet/net";
import {
  owedElsewhere, pairsToAsk, payable, payerReserve, payerRows, readPair, signedSince, takeOf, takeSum,
  type Answer, type InboxList, type PairRead, type Payable, type PayerRow,
} from "./people";
import { placeIn } from "./Page";
import { MORE } from "./More";

const key = (s: bigint) => ({ secret: bigToBytes(s, 32), pub: keyPairFromSecret(s).pubHex });
const ME = key(3n), A = key(2n), B = key(5n), C = key(7n);
const NOW = 1_795_400_000_000;
const ERG = 1_000_000_000n;
const TOKEN = WALLET_DENOMS[1] as Denomination;
const ONLY_ERG = new Set<Denomination>(["erg"]);
const down = localProblem("network", "x");
const TIP = 1_923_300;

const view = (o: Partial<NoteView> = {}): NoteView => ({ total: 2n * ERG, redeemed: 0n, outstanding: 2n * ERG, committed: 2n * ERG, redeemableNow: 2n * ERG, stage: "committed", confirmedHeight: 1, timestamp: 1n, ...o });
const reserve = (o: Partial<TrackedReserve> = {}): TrackedReserve => ({ box: "a1".repeat(32), owner: ME.pub, collateral: 10n * ERG, debt: 0n, nft: TRACKER_NFT, token: null, updatedHeight: TIP, updatedAt: 1, ratio: null, refundHeight: 0, pendingRedemption: 0n, ...o });
const row = (pk: string, read: PairRead, denom: Denomination = "erg"): PayerRow => ({ pk, name: null, denom, watched: true, read });
const noteRow = (pk: string, v: NoteView, staleAt: number | null = null) => row(pk, { k: "note", view: v, staleAt });
const list = (items: InboxList["items"] = [], o: Partial<InboxList> = {}): InboxList => ({ items, refused: 0, staleAt: null, ...o });
const watch = (pk: string, tokens?: Denomination[]): WatchedIssuer => ({ pk, name: null, addedAt: 1, receipt: null, ...(tokens ? { tokens: tokens.map((denom) => ({ denom, receipt: null })) } : {}) });

function stored(o: { redeemed?: bigint; forge?: boolean; to?: string } = {}): string {
  const total = 2n * ERG, ts = BigInt(NOW - 3_600_000);
  const sig = signBasis(noteMessage({ issuer: A.pub, recipient: ME.pub, totalDebt: o.forge ? total + 1n : total, timestamp: ts, trackerNft: TRACKER_NFT, denomination: "erg" }), A.secret, A.pub);
  const left = total - (o.redeemed ?? 0n);
  return `{"success":true,"error":null,"data":{"issuer_pubkey":"${A.pub}","recipient_pubkey":"${o.to ?? ME.pub}","amount_collected":${total},"amount_redeemed":${o.redeemed ?? 0n},"timestamp":${ts},"signature":"${bytesToHex(sig)}","tracker_nft_id":"${TRACKER_NFT}","denomination":"erg","confirmation":{"status":"confirmed","confirmed_total_debt":${total},"pending_total_debt":null,"confirmed_box_id":"${"b2".repeat(32)}","confirmed_height":1923200,"pending_tx_id":null,"redeemable":true,"redeemable_amount":${left}}}}`;
}
const read = (a: Partial<Answer<string>>) => readPair({ value: null, at: null, problem: null, ...a }, A.pub, ME.pub, "erg", NOW);

describe("one pair's answer", () => {
  it("not here yet, failed, no note", () => {
    expect(read({})).toEqual({ k: "reading" });
    expect(read({ problem: down }).k).toBe("failed");
    expect(read({ at: 5 })).toEqual({ k: "none" });
    // «no note» that could not be read again is not a zero
    expect(read({ at: 5, problem: down }).k).toBe("failed");
  });
  it("a note partly taken; an old answer keeps its time", () => {
    const r = read({ value: stored({ redeemed: ERG / 2n }), at: 5 });
    expect(r).toMatchObject({ k: "note", staleAt: null, view: { redeemed: ERG / 2n, outstanding: 3n * ERG / 2n, redeemableNow: 3n * ERG / 2n } });
    expect(read({ value: stored(), at: 5, problem: down })).toMatchObject({ k: "note", staleAt: 5 });
  });
  it("a forged signature, another receiver, broken text: never counted", () => {
    for (const value of [stored({ forge: true }), stored({ to: B.pub }), "{"]) expect(read({ value, at: 5 })).toEqual({ k: "bad" });
  });
});

describe("whom the wallet asks about", () => {
  it("nobody one by one while the whole signed list is here or on its way", () => {
    expect(pairsToAsk([watch(A.pub)], list(), ONLY_ERG)).toEqual([]);
    expect(pairsToAsk([watch(A.pub)], null, ONLY_ERG, true)).toEqual([]);
  });
  it("the followed payers otherwise, the first ones only, and a token only while the tracker takes it", () => {
    expect(pairsToAsk([watch(A.pub, [TOKEN])], null, ONLY_ERG)).toEqual([{ pk: A.pub, denom: "erg" }]);
    expect(pairsToAsk([watch(A.pub, [TOKEN])], null, new Set<Denomination>(["erg", TOKEN]))).toHaveLength(2);
    const many = Array.from({ length: WATCH_POLLED + 3 }, (_, i) => watch(key(BigInt(i + 20)).pub));
    expect(pairsToAsk(many, null, ONLY_ERG)).toHaveLength(WATCH_POLLED);
    const rows = payerRows(many, null, ONLY_ERG, () => ({ k: "none" }));
    expect(rows.filter((r) => r.read.k === "skipped")).toHaveLength(3);
    // the ones past the limit make the sum a part
    expect(takeSum(rows, null, null)).toMatchObject({ unread: 3, whole: false });
  });
  it("a list with refused records: the followed payers it does not name are asked too", () => {
    const l = list([{ issuer: B.pub, denom: "erg", view: view() }], { refused: 1 });
    expect(pairsToAsk([watch(A.pub), watch(B.pub)], l, ONLY_ERG)).toEqual([{ pk: A.pub, denom: "erg" }]);
    const rows = payerRows([watch(A.pub), watch(B.pub)], l, ONLY_ERG, () => ({ k: "bad" }));
    expect(rows.map((r) => [r.pk, r.read.k])).toEqual([[B.pub, "note"], [A.pub, "bad"]]);
    expect(takeSum(rows, l, [reserve({ owner: B.pub })])).toMatchObject({ value: 2n * ERG, unread: 1, whole: false });
  });
});

describe("what one note gives now", () => {
  it("no more than the payer's reserve can pay, less redemptions already waiting", () => {
    expect(takeOf(view(), "erg", reserve())).toEqual({ amount: 2n * ERG, why: null });
    expect(takeOf(view(), "erg", reserve({ collateral: ERG }))).toEqual({ amount: ERG - 1_000_000n, why: "short" });
    expect(takeOf(view(), "erg", reserve({ collateral: 2n * ERG, pendingRedemption: ERG }))).toEqual({ amount: ERG - 1_000_000n, why: "short" });
    expect(takeOf(view(), "erg", reserve({ collateral: 1_000_000n }))).toEqual({ amount: 0n, why: "short" });
  });
  it("no reserve, reserves not read, too little left, not recorded on Ergo yet", () => {
    expect(takeOf(view(), "erg", null)).toEqual({ amount: 0n, why: "gone" });
    expect(takeOf(view(), "erg", undefined)).toEqual({ amount: 2n * ERG, why: "unread" });
    expect(takeOf(view({ redeemableNow: REDEEM_MIN - 1n }), "erg", reserve())).toEqual({ amount: 0n, why: "small" });
    expect(takeOf(view({ redeemableNow: 0n, stage: "local", committed: null }), "erg", null)).toEqual({ amount: 0n, why: null });
  });
  it("the payer's reserve is the one of that denomination bound to our tracker", () => {
    const erg = reserve({ owner: A.pub }), other = reserve({ owner: A.pub, nft: "00".repeat(32) }), tok = reserve({ owner: A.pub, token: tokenIdOf(TOKEN) });
    expect(payerReserve([other, tok, erg], A.pub, "erg")).toBe(erg);
    expect(payerReserve([other, tok, erg], A.pub, TOKEN)).toBe(tok);
    expect(payerReserve([other], A.pub, "erg")).toBeNull();
    expect(payerReserve(null, A.pub, "erg")).toBeUndefined();
  });
});

describe("«You can take»", () => {
  const all = [reserve({ owner: A.pub }), reserve({ owner: B.pub, collateral: ERG }), reserve({ owner: C.pub })];
  it("adds what can be taken now and keeps apart what is not recorded yet", () => {
    const rows = [noteRow(A.pub, view()), noteRow(B.pub, view()), noteRow(C.pub, view({ redeemableNow: 0n, committed: null, stage: "local" }))];
    expect(takeSum(rows, list(), all)).toEqual({ value: 3n * ERG - 1_000_000n, waiting: 2n * ERG, unread: 0, reading: 0, whole: true, staleAt: null, reservesUnread: false });
  });
  it("nothing read is no figure; an empty whole list is a true zero", () => {
    expect(takeSum([], null, null)).toMatchObject({ value: null, whole: false });
    expect(takeSum([row(A.pub, { k: "failed", problem: down })], null, null)).toMatchObject({ value: null, unread: 1, whole: false });
    expect(takeSum([row(A.pub, { k: "reading" })], null, null)).toMatchObject({ value: null, reading: 1 });
    expect(takeSum([], list(), null)).toMatchObject({ value: 0n, whole: true });
  });
  it("one of two not read: the sum is a part and says so; followed payers alone are never the whole", () => {
    expect(takeSum([noteRow(A.pub, view()), row(B.pub, { k: "failed", problem: down })], null, all)).toMatchObject({ value: 2n * ERG, unread: 1, whole: false });
    expect(takeSum([noteRow(A.pub, view())], null, all)).toMatchObject({ value: 2n * ERG, unread: 0, whole: false });
  });
  it("old answers keep the oldest time; unread reserves are said", () => {
    expect(takeSum([noteRow(A.pub, view(), 9), noteRow(B.pub, view(), 7)], null, all).staleAt).toBe(7);
    expect(takeSum([noteRow(A.pub, view())], list([], { staleAt: 4 }), all).staleAt).toBe(4);
    expect(takeSum([noteRow(A.pub, view())], list(), null)).toMatchObject({ value: 2n * ERG, reservesUnread: true });
  });
  it("token amounts are never added to ERG", () => {
    expect(takeSum([noteRow(A.pub, view()), row(B.pub, { k: "note", view: view(), staleAt: null }, TOKEN)], list(), all).value).toBe(2n * ERG);
  });
});

const entry = (o: Partial<JournalEntry>): JournalEntry => ({ v: 1, id: "n1", kind: "note", pub: ME.pub, state: "sent", txId: null, signedRaw: "", unsignedRaw: null, inputs: [], createdAt: 100, updatedAt: 100, sendAttempts: 1, firstSendAt: null, lastSendAt: null, lastHeight: null, inclusionHeight: null, error: null, meta: { to: A.pub, total: String(ERG), added: String(ERG) }, retiredAt: null, ...o } as JournalEntry);

describe("«You can pay»", () => {
  type G = Parameters<typeof payable>[0]["gate"];
  const pay = (o: { gate: Partial<G>; listed?: TrackedReserve[] | null; entries?: JournalEntry[]; creating?: JournalEntry["state"] | null }): Payable =>
    payable({ gate: { value: null, at: 200, problem: null, ...o.gate }, listed: o.listed ?? null, entries: o.entries ?? [], pub: ME.pub, height: TIP, creating: o.creating ?? null });
  const own = (o: Partial<TrackedReserve> = {}): G["value"] => ({ k: "own", r: reserve(o) });

  it("the reserve less what is promised, never below 0", () => {
    expect(pay({ gate: { value: own({ debt: 3n * ERG }) } })).toEqual({ k: "amount", value: 7n * ERG, collateral: 10n * ERG, debt: 3n * ERG, staleAt: null });
    expect(pay({ gate: { value: own({ debt: 11n * ERG }) } })).toMatchObject({ k: "amount", value: 0n });
  });
  it("a payment signed after the figure was read is taken off at once, one before it is not taken twice", () => {
    const after = entry({ createdAt: 201 }), before = entry({ id: "n0", createdAt: 199 });
    expect(pay({ gate: { value: own() }, entries: [after, before] })).toMatchObject({ value: 9n * ERG });
    expect(signedSince([entry({ createdAt: 201, state: "failed" }), entry({ createdAt: 201, pub: A.pub }), entry({ createdAt: 201, kind: "t1" })], ME.pub, 200)).toBe(0n);
  });
  it("not read, read with an old answer", () => {
    expect(pay({ gate: { at: null } })).toEqual({ k: "reading" });
    expect(pay({ gate: { at: null, problem: down } }).k).toBe("failed");
    expect(pay({ gate: { value: own(), problem: down } })).toMatchObject({ k: "amount", staleAt: 200 });
    // «no reserve» that could not be read again proves nothing
    expect(pay({ gate: { value: { k: "none" }, problem: down } }).k).toBe("failed");
  });
  it("no reserve, being created, two of them, one that is not this key's", () => {
    expect(pay({ gate: { value: { k: "none" } } })).toEqual({ k: "none" });
    expect(pay({ gate: { value: { k: "none" } }, creating: "mempool" })).toEqual({ k: "creating", state: "mempool" });
    expect(pay({ gate: { value: own() }, listed: [reserve(), reserve({ box: "c3".repeat(32) })] })).toEqual({ k: "several", n: 2 });
    // a token reserve beside the ERG one is no second ERG reserve
    expect(pay({ gate: { value: own() }, listed: [reserve(), reserve({ token: tokenIdOf(TOKEN) })] }).k).toBe("amount");
    expect(pay({ gate: { value: { k: "unproven", rs: [reserve()] } } })).toEqual({ k: "unproven" });
    expect(pay({ gate: { value: { k: "unchecked", rs: [reserve()] } } })).toEqual({ k: "unchecked" });
  });
  it("in refund: nothing to pay with, open once its block is here", () => {
    expect(pay({ gate: { value: own({ refundHeight: TIP - 10, debt: ERG }) } })).toMatchObject({ k: "refund", open: false, debt: ERG });
    expect(pay({ gate: { value: own({ refundHeight: 1 }) } })).toMatchObject({ k: "refund", open: true });
  });
  it("what is promised to others is told only when every line was read", () => {
    const p = pay({ gate: { value: own({ debt: 3n * ERG }) } });
    expect(owedElsewhere(p, 0n, [ERG, ERG / 2n])).toBe(3n * ERG / 2n);
    expect(owedElsewhere(p, 0n, [3n * ERG])).toBe(0n);
    expect(owedElsewhere(p, 0n, [ERG, null])).toBeNull();
    expect(owedElsewhere(p, 1n, [])).toBeNull();
    expect(owedElsewhere({ k: "none" }, 0n, [])).toBeNull();
  });
});

describe("the new menu", () => {
  it("lights the place a screen belongs to", () => {
    const at = (s: string) => placeIn(`/wallet/mainnet${s}`);
    for (const s of ["", "/", "/person", "/setup"]) expect(at(s)).toBe("/wallet/mainnet");
    expect(at("/pay")).toBe("/wallet/mainnet/pay");
    expect(at("/receive")).toBe("/wallet/mainnet/receive");
    for (const s of ["/more", "/reserve", "/refund", "/settings", "/withdraw"]) expect(at(s)).toBe("/wallet/mainnet/more");
  });
  it("«More» holds every screen that is not in the bar", () => {
    const to = MORE.flatMap((g) => g.items.map((i) => i[0]));
    for (const s of ["reserve", "topup", "refund", "redeem", "fund", "withdraw", "activity", "settings"]) expect(to).toContain(`/wallet/mainnet/${s}`);
    for (const s of ["/wallet", "/network", "/learn"]) expect(to).toContain(s);
  });
});
