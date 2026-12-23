// Round 9b (SHOULD-1): each round 9 refusal of POST /notes in its own words, amounts in their unit, without the
// tracker's English (nanoERG, keys) under it; the issuer's review offers no «hold to sign» above the reserve on chain and
// says by how much to top it up; RU speaks of «забрать».
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { addI18n, setLang } from "@/app/lang";
import { problemOf, type Problem } from "@/mainnet/net";
import strings from "./strings";
import { ProblemText } from "./ui";
import paySrc from "./Pay.tsx?raw";

const EN = strings.en as Record<string, string>;
const RU = strings.ru as Record<string, string>;
const ME = "03" + "ab".repeat(32);
const B = "02" + "cd".repeat(32);
const TX = "5b88633ea0467f2333ce3b5b878d85620341b2984659011dcda27ac700edf518";
const env = (error: string) => JSON.stringify({ success: false, data: null, error });
const answer = (status: number, error: string): Problem => problemOf("notes", { ok: true, status, text: env(error), retryAfterMs: null, sentAt: 0, receivedAt: 1 })!;
const html = (p: Problem) => renderToStaticMarkup(<MemoryRouter><ProblemText p={p} what="note" /></MemoryRouter>);
const text = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, "\"").replace(/ /g, " ");

beforeAll(() => {
  // server rendering warns about every useLayoutEffect (the router's): expected here, kept out of the output
  const err = console.error.bind(console);
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { if (!String(a[0]).includes("useLayoutEffect does nothing on the server")) err(...a); });
  addI18n(strings);
  setLang("en");
});
afterAll(() => vi.restoreAllMocks());

describe("POST /notes refusals in their own words (SHOULD-1)", () => {
  it("the coverage cap: what you would owe, what the reserve holds and what to add, in ERG; no raw reason", () => {
    const out = text(html(answer(409, `issuer ${ME}: this note would raise the outstanding debt in erg to 1500000000, above the 1000000000 its reserve holds (server.notes_require_full_collateral)`)));
    expect(out).toContain("after this one 1.50 ERG would be promised, and the deposit holds 1.00 ERG. Add at least 0.50 ERG to the deposit first");
    expect(out).not.toContain("1500000000");
    expect(out).not.toContain(ME);
    expect(out).not.toContain(EN["mw.err.says"]);
    expect(out).not.toContain(EN["mw.err.conflictNote"]);
    const none = text(html(answer(409, `issuer ${ME}: this note would raise the outstanding debt in erg to 250000000, and there is no reserve in that denomination (server.notes_require_full_collateral)`)));
    expect(none).toContain("after this one 0.25 ERG would be promised, and it sees no deposit of yours");
  });

  it("a redemption of the pair waiting: what the tracker waits for, and the transaction", () => {
    const head = `the note of issuer ${ME} to ${B} in erg: redemption ${TX} `;
    const chain = html(answer(409, head + "is waiting for the chain; try again once it is confirmed, or once it can no longer be mined (its reserve box spent by another transaction, or the tracker box it reads replaced by a confirmed commit)"));
    expect(text(chain)).toContain(EN["mw.err.pairPending.chain"]);
    expect(chain).toContain(`href="https://ergoscan.me/tx/${TX}"`);
    expect(text(chain)).not.toContain(EN["mw.err.says"]);
    expect(text(html(answer(409, head + "was found on chain (it was not submitted through this tracker); the tracker applies it once it is deep enough")))).toContain(EN["mw.err.pairPending.found"]);
    expect(text(html(answer(409, head + "has not been seen in a mempool or on chain for 30 checks; it is released once it can no longer be mined")))).toContain(EN["mw.err.pairPending.missing"]);
    expect(text(html(answer(409, head + "is applied, but the tracker's reserve tree is out of step with the chain (x); an operator has to look at it")))).toContain(EN["mw.err.pairPending.mismatch"]);
  });

  it("a stale first note says the limit and the age in readable units; a recipient off the curve says so", () => {
    const stale = text(html(answer(400, "the first note of an (issuer, recipient) pair must be signed within 600 s of the tracker's clock; timestamp 1795000000000 is 4000 s old (server.notes_new_pair_max_age_secs)")));
    expect(stale).toContain("signed in the last 10 min by its clock; this one was signed 66 min ago");
    expect(text(html(answer(400, "the first note of an (issuer, recipient) pair must be signed within 90 s of the tracker's clock; timestamp 1 is 200000 s old (server.notes_new_pair_max_age_secs)"))))
      .toContain("in the last 90 s by its clock; this one was signed 2 d ago");
    expect(text(html(answer(400, "recipient_pubkey is not a valid compressed secp256k1 public key")))).toBe(EN["mw.err.notPoint"]);
  });

  it("a build refused by the queue says so, and keeps the tracker's words (its times)", () => {
    const why = "failed_not_oldest_note: reserve is distressed; only the oldest outstanding debt (first seen by this tracker at 1795000000000 ms, note timestamp 1794999990000) may redeem, the requested one was first seen at 1795000500000 ms (note timestamp 1795000400000)";
    const p = problemOf("build", { ok: true, status: 400, text: env(why), retryAfterMs: null, sentAt: 0, receivedAt: 1 })!;
    const out = text(renderToStaticMarkup(<MemoryRouter><ProblemText p={p} what="build" /></MemoryRouter>));
    expect(out).toContain(EN["mw.err.notFirst"]);
    expect(out).toContain(`${EN["mw.err.says"]} ${why}`);
  });

  it("other refusals keep the tracker's own words under the wallet's", () => {
    const out = text(html(answer(409, "issuer has no active reserve under this tracker")));
    expect(out).toContain(EN["mw.err.conflictNote"]);
    expect(out).toContain(`${EN["mw.err.says"]} issuer has no active reserve under this tracker`);
  });
});

describe("the issuer's review above the reserve (SHOULD-1)", () => {
  it("offers no «hold to sign» while the notes out would exceed the reserve on chain, and leads to a top-up", () => {
    const review = paySrc.slice(paySrc.indexOf("{over ? ("), paySrc.indexOf("<Key variant=\"quiet\" onClick={() => setPhase({ k: \"edit\" })}>"));
    const hold = review.indexOf("hold=\"sign\"");
    const otherwise = review.indexOf(") : (");
    expect(otherwise).toBeGreaterThan(0);
    expect(hold).toBeGreaterThan(otherwise); // only in the branch that is not over
    expect(review.slice(0, otherwise)).toContain("t(\"mw.pay.overB\", { debt: amtText(debtAfter!, d.denom), reserve: amtText(d.onChain, d.denom), short: amtText(debtAfter! - d.onChain, d.denom) })");
    expect(review.slice(0, otherwise)).toContain("/wallet/mainnet/${d.proven ? \"topup\" : \"reserve\"}");
    expect(paySrc).toContain("const over = d !== null && debtAfter !== null && debtAfter > d.onChain;");
  });

  it("no text says any more that the tracker accepts a note above the reserve", () => {
    for (const [k, s] of Object.entries(EN)) expect([k, /only warns|tracker accepts it/i.test(s)]).toEqual([k, false]);
    for (const [k, s] of Object.entries(RU)) expect([k, /только предупреждает|трекер это примет/iu.test(s)]).toEqual([k, false]);
    expect(EN["mw.pay.overB"]).toContain("Add at least {short} to the deposit first");
    expect(RU["mw.pay.overB"]).toContain("Сначала добавьте в залог не меньше {short}");
  });
});

describe("RU: the new refusals speak of «забрать»", () => {
  it("none of the new or changed texts says «гасить» / «погасить» / «погашено»", () => {
    const keys = Object.keys(RU).filter((k) => /^mw\.err\.(cover|coverNone|pairPending\.|staleFirst|notPoint|notFirst)|^mw\.pay\.(over|signNew|uncertain)/.test(k));
    expect(keys.length).toBe(15);
    for (const k of keys) expect([k, /гаси|гасит|погаси|погашено|гасится/iu.test(RU[k])]).toEqual([k, false]);
  });
});
