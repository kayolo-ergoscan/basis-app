// Round 9b (review MUST-1): a note that got a definite refusal never leaves Pay stuck. Before, «Send the same note
// again» kept a refused note "signed" with send attempts, so every later payment to that receiver stopped at it
// (mw.pay.uncertain), abandon() refused it and a full wipe of the key's journal said "journal-unresolved". Real journal
// (fake IndexedDB), the tracker's exact round 9 answers.
import { describe, expect, it } from "vitest";
import { TRACKER_NFT, type StoredNote } from "@/mainnet/tx";
import { localProblem, problemOf, type Problem } from "@/mainnet/net";
import { pairJournalOf } from "@/mainnet/flows";
import { noteScope, type JournalEntry, type MainnetVault } from "@/mainnet/vault";
import { FakeBrowser, PASS } from "@/mainnet/vault/__tests__/fakes";
import { backUp, code, openTab } from "@/mainnet/vault/__tests__/helpers";
import { settleNoteAnswer } from "./notepost";
import paySrc from "./Pay.tsx?raw";

const B = "02" + "cd".repeat(32);
const TX = "5b88633ea0467f2333ce3b5b878d85620341b2984659011dcda27ac700edf518";
const TS = 1_795_000_000_000n;
const SIG = "ab".repeat(65);
const env = (error: string) => JSON.stringify({ success: false, data: null, error });
const answer = (status: number, error: string): Problem => problemOf("notes", { ok: true, status, text: env(error), retryAfterMs: null, sentAt: 0, receivedAt: 1 })!;

async function setup(): Promise<{ v: MainnetVault; pub: string }> {
  const v = await openTab(new FakeBrowser());
  await v.create(PASS);
  await backUp(v);
  return { v, pub: v.getState().key!.pub };
}

/** A note as Pay records it (vault.signToJournal "note"): the POST body and the fields the pair is compared with. */
async function recordNote(v: MainnetVault, pub: string, total = 500_000_000n, ts = TS): Promise<JournalEntry> {
  const body = JSON.stringify({ recipient_pubkey: B, amount: Number(total), timestamp: Number(ts), signature: SIG, issuer_pubkey: pub, tracker_nft_id: TRACKER_NFT, denomination: "erg" });
  return v.journal.record({ kind: "note", pub, signedRaw: body, meta: { to: B, total: total.toString(), added: total.toString(), ts: ts.toString(), sig: SIG, status: "draft" } });
}

const storedAs = (pub: string, e: JournalEntry): StoredNote => ({
  issuer: pub, recipient: B, amountCollected: BigInt(String(e.meta.total)), amountRedeemed: 0n, timestamp: BigInt(String(e.meta.ts)),
  signature: String(e.meta.sig), trackerNft: TRACKER_NFT, denomination: "erg", confirmation: null,
} as StoredNote);

const noPairRead = async (): Promise<never> => { throw new Error("the pair must not be read here"); };

describe("a refused note never leaves Pay stuck (round 9b, MUST-1)", () => {
  it("a first note that timed out and is then refused for good is closed: the next payment goes on, the journal can be wiped", async () => {
    const { v, pub } = await setup();
    const ts0 = await v.journal.claimTimestamp(noteScope(pub, B), Number(TS)); // as Pay claims it before signing
    const e = await recordNote(v, pub, 500_000_000n, BigInt(ts0));
    // the first POST: no answer in time → it stays open, maybe at the tracker
    await v.journal.markSending(e.id);
    expect(await settleNoteAnswer(v.journal, e, localProblem("timeout"), { earlier: false, pair: noPairRead })).toBe("open");
    let list = await v.journal.list({ pub, kind: "note" });
    expect(pairJournalOf(list, pub, B).uncertain.map((x) => x.id)).toEqual([e.id]); // Pay stops at it (mw.pay.uncertain)
    expect(await code(v.journal.abandon(e.id))).toBe("bad-transition"); // it may have reached the tracker
    expect(await code(v.wipe({ journal: true }))).toBe("journal-unresolved");

    // «Send the same note again»: the pair shows nothing, the tracker refuses it with the coverage cap
    const again = await v.journal.markSending(e.id);
    const cap = answer(409, `issuer ${pub}: this note would raise the outstanding debt in erg to 500000000, above the 100000000 its reserve holds (server.notes_require_full_collateral)`);
    let reads = 0;
    expect(await settleNoteAnswer(v.journal, again, cap, { earlier: again.sendAttempts > 1, pair: async () => { reads++; return null; } })).toBe("failed");
    expect(reads).toBe(1);
    const closed = (await v.journal.get(e.id))!;
    expect(closed).toMatchObject({ state: "failed", sendAttempts: 2 });
    expect(closed.error).toBe("this note would raise the outstanding debt in erg to 500000000, above the 100000000 its reserve holds (server.notes_require_full_collateral)");

    // the next payment is not stopped, and signs a new note: a new timestamp, the same cumulative logic (no note so far)
    list = await v.journal.list({ pub, kind: "note" });
    expect(pairJournalOf(list, pub, B)).toEqual({ accepted: 0n, uncertain: [] });
    const nextTs = await v.journal.claimTimestamp(noteScope(pub, B), Number(TS) - 5_000);
    expect(nextTs).toBe(ts0 + 1); // never the refused note's timestamp again
    const fresh = await recordNote(v, pub, 500_000_000n, BigInt(nextTs));
    expect(fresh.id).not.toBe(e.id);
    expect(await v.journal.abandon(fresh.id)).toMatchObject({ state: "abandoned" }); // a new note never sent can be dropped

    // nothing of this key is open any more: a full wipe takes its journal
    await v.wipe({ journal: true });
    expect(await v.journal.list({ pub })).toEqual([]);
    v.close();
  });

  it("every round 9 refusal of a note sent again closes it, unless the pair shows that an earlier attempt got there", async () => {
    const { v, pub } = await setup();
    const refusals = [
      answer(409, `the note of issuer ${pub} to ${B} in erg: redemption ${TX} is waiting for the chain; try again once it is confirmed, or once it can no longer be mined (its reserve box spent by another transaction, or the tracker box it reads replaced by a confirmed commit)`),
      answer(400, "the first note of an (issuer, recipient) pair must be signed within 600 s of the tracker's clock; timestamp 1795000000000 is 4000 s old (server.notes_new_pair_max_age_secs)"),
      answer(400, "recipient_pubkey is not a valid compressed secp256k1 public key"),
      answer(400, "Past timestamp"),
      answer(409, `the reserve ${"7".repeat(64)} of issuer ${pub} is in refund (since height 1900000); new notes are not accepted against it`),
    ];
    let ts = TS;
    for (const pr of refusals) {
      const e = await recordNote(v, pub, 500_000_000n, (ts += 10n));
      await v.journal.markSending(e.id);
      const sent = await v.journal.markSending(e.id);
      expect([pr.kind, await settleNoteAnswer(v.journal, sent, pr, { earlier: true, pair: async () => null })]).toEqual([pr.kind, "failed"]);
      expect((await v.journal.get(e.id))!.state).toBe("failed");
    }
    // «Past timestamp» for a note whose earlier attempt was taken: the pair holds exactly it → recorded, not failed
    const taken = await recordNote(v, pub, 600_000_000n, (ts += 10n));
    await v.journal.markSending(taken.id);
    const sent = await v.journal.markSending(taken.id);
    expect(await settleNoteAnswer(v.journal, sent, answer(400, "Past timestamp"), { earlier: true, pair: async () => storedAs(pub, taken) })).toBe("sent");
    expect((await v.journal.get(taken.id))!).toMatchObject({ state: "sent", error: null, meta: { status: "local_only" } });
    v.close();
  });

  it("a first attempt's refusal fails at once; no clear answer, or a pair that cannot be read, keeps the note open", async () => {
    const { v, pub } = await setup();
    const first = await recordNote(v, pub);
    const sent1 = await v.journal.markSending(first.id);
    const pending = answer(409, `the note of issuer ${pub} to ${B} in erg: redemption ${TX} is waiting for the chain; try again once it is confirmed`);
    expect(await settleNoteAnswer(v.journal, sent1, pending, { earlier: false, pair: noPairRead })).toBe("failed");

    const second = await recordNote(v, pub, 500_000_000n, TS + 1n);
    await v.journal.markSending(second.id);
    const sent2 = await v.journal.markSending(second.id);
    for (const pr of [answer(503, "Tracker thread unavailable"), localProblem("network"), answer(429, "slow down")]) {
      expect(await settleNoteAnswer(v.journal, sent2, pr, { earlier: true, pair: noPairRead })).toBe("open");
    }
    expect(await settleNoteAnswer(v.journal, sent2, pending, { earlier: true, pair: async () => "bad" })).toBe("open");
    expect((await v.journal.get(second.id))!).toMatchObject({ state: "signed", error: `redemption ${TX} is waiting for the chain; try again once it is confirmed` });
    // and a 2xx records it
    expect(await settleNoteAnswer(v.journal, sent2, null, { earlier: true, pair: noPairRead })).toBe("sent");
    expect((await v.journal.get(second.id))!.state).toBe("sent");
    v.close();
  });

  it("Pay settles both sends through it: the first POST, and «Send the same note again» with the pair read after a refusal", () => {
    const sign = paySrc.slice(paySrc.indexOf("async function signAndPost("), paySrc.indexOf("async function postAgain("));
    expect(sign).toContain("settleNoteAnswer(vault.journal, entry, pr, { earlier: false");
    expect(sign).not.toContain("const definite =");
    const again = paySrc.slice(paySrc.indexOf("async function postAgain("), paySrc.indexOf("const d = phase.k === \"review\""));
    const post = again.indexOf("net().postNote(e.signedRaw");
    expect(post).toBeGreaterThan(0);
    expect(again.indexOf("settleNoteAnswer(vault.journal, e, r.ok ? null : r.problem")).toBeGreaterThan(post);
    expect(again).toContain("earlier: e.sendAttempts > 0");
  });
});
