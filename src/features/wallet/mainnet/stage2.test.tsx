// Stage 2: Pay and Redeem in the new look, the locked wallet, one word for each thing. What must not get lost: the
// warning that the receiver needs a Basis wallet on every way to a payment, the review read from what is signed, one
// payment per press, and nothing of people and sums under the lock.
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { addI18n, setLang } from "@/app/lang";
import { TRACKER_NFT } from "@/mainnet/tx";
import type { JournalEntry, MainnetVault, VaultState } from "@/mainnet/vault";
import pay from "./Pay.tsx?raw";
import redeem from "./Redeem.tsx?raw";
import person from "./Person.tsx?raw";
import strings from "./strings";
import { MwCtx } from "./ctx";
import { PayScreen, personOf, readTo } from "./Pay";
import { LockedScreen, hiddenWhenLocked } from "./Locked";
import { INBOX_TOKEN_KEY } from "./inbox";
import { lockInboxWith } from "./useInbox";

const ME = "02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9";
const ANNA = "02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5";
const EN = strings.en as Record<string, string>, RU = strings.ru as Record<string, string>;
const request = `#to=${ANNA}&amount=250000000&nft=${TRACKER_NFT}&name=Anna`;

beforeAll(() => {
  const err = console.error.bind(console);
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { if (!String(a[0]).includes("useLayoutEffect does nothing on the server")) err(...a); });
  addI18n(strings);
  setLang("en");
});

const note = (state: string, attempts = 1): JournalEntry => ({ id: "n1", pub: ME, kind: "note", state, txId: null, signedRaw: "{}", inputs: [], sendAttempts: attempts, createdAt: 1, updatedAt: 1, error: null, inclusionHeight: null, meta: { to: ANNA, total: "1000000000", added: "1000000000", ts: "5", sig: "00" } } as unknown as JournalEntry);
const page = (el: JSX.Element, path: string, status: "locked" | "unlocked" = "unlocked", entries: JournalEntry[] = []) => renderToStaticMarkup(
  <MemoryRouter initialEntries={[path]}><MwCtx.Provider value={{ vault: { notePolicy: () => ({ passphrase: false }) } as unknown as MainnetVault, entries, height: 1923300, me: { pub: ME, address: "9gQojEoYr8vjJyG1jQS5EAZ3Pupun6DbojoyDESvCZYi3M9VyYF", tree: "0008cd" + ME },
    state: { status, backedUp: true, lockReason: null, missing: [], persisted: true, v: 1, key: { pub: ME, address: "9gQojEoYr8vjJyG1jQS5EAZ3Pupun6DbojoyDESvCZYi3M9VyYF" } } as unknown as VaultState }}>{el}</MwCtx.Provider></MemoryRouter>);

describe("whom to pay", () => {
  it("a pasted or scanned request opens as a request; a receipt, another tracker's request or another page does not", () => {
    expect(readTo(`https://basis.ergoscan.me/wallet/mainnet/pay${request}`)).toMatchObject({ k: "request" });
    expect(readTo(`https://basis.ergoscan.me/wallet/mainnet/pay${request.replace(TRACKER_NFT, "11".repeat(32))}`)).toEqual({ k: "bad", why: "badLink" });
    expect(readTo("https://basis.ergoscan.me/wallet/mainnet/receive#note=abc")).toEqual({ k: "bad", why: "receipt" });
    expect(readTo("https://example.org/")).toEqual({ k: "bad", why: "badLink" });
    expect(readTo(ANNA)).toEqual({ k: "key" });
    expect(readTo("")).toEqual({ k: "key" });
  });

  it("a person's «Pay» names the key only: it never passes for a payment request", () => {
    expect(personOf(`#k=${ANNA}`)).toBe(ANNA);
    expect(personOf("#k=02ff")).toBe("");
    expect(personOf(request)).toBe("");
    expect(person).toContain("to={`/wallet/mainnet/pay#k=${pk}`}");
    expect(readTo(`#k=${ANNA}`)).toEqual({ k: "bad", why: "badLink" });
    expect(page(<PayScreen />, `/wallet/mainnet/pay#k=${ANNA}`)).toContain(EN["mw.p2.pay.strangerWait"]);
  });
});

describe("the review shows what is signed", () => {
  const review = pay.slice(pay.indexOf("the object signAndPost signs"), pay.indexOf('<div className="pw-steps">'));
  it("Pay: the draft, not the fields; the receiver warning before the hold on every way", () => {
    expect(review).toContain("raw={d.add}");
    expect(review).toContain("pk={d.to}");
    expect(review).toContain("signAndPost(d)");
    expect(review).not.toMatch(/amountText|toText|\bkey\.key\b|[^.]\badd\b/);
    // known to use Basis / a request / neither: each has its words, the last one its switch, which the hold waits for
    for (const k of ["mw.p2.pay.seen", "mw.p2.pay.fromLink", "mw.pay.basisB", "mw.pay.basisAck", "mw.warn.notes", "mw.pay.cumulative"]) expect(review).toContain(`t("${k}")`);
    expect(review).toContain("(!toUsesBasis && !basisAck)");
    expect(review.indexOf("mw.pay.basisAck")).toBeLessThan(review.indexOf('hold="sign"'));
  });

  it("Redeem: the checked transaction, not the fields", () => {
    const r = redeem.slice(redeem.indexOf("the object sign() signs"), redeem.indexOf('<div className="pw-steps">'));
    for (const x of ["l1.payout}", "l1.expect.recipient", "l1.expect.issuer", "l1.expect.amount", "l1.fee", "phase.l2.eval?.checks.length", "once(sign)"]) expect(r).toContain(x);
    expect(r).not.toMatch(/amountText|setIssuer|\bissuer=|pk=\{issuer\}/);
  });

  it("each press goes through one gate: a second one before the next render does nothing", () => {
    for (const x of ["once(review)", "once(() => signAndPost(d))", "once(() => postAgain(failedEntry.id))", "once(() => postAgain(e.id))"]) expect(pay).toContain(x);
    expect(pay.match(/void (review|signAndPost|postAgain)\(/g)).toBeNull();
    for (const x of ["once(() => guard(() => prepare()))", "once(sign)"]) expect(redeem).toContain(x);
  });
});

describe("a payment without an answer", () => {
  it("is on top of Pay after a reload, to be sent again as it was signed; one never sent can be dropped", () => {
    const sent = page(<PayScreen />, "/wallet/mainnet/pay", "unlocked", [note("signed")]);
    expect(sent).toContain(EN["mw.p2.pay.openT"]);
    expect(sent).toContain(EN["mw.p2.pay.resend"]);
    expect(sent).not.toContain(EN["mw.track.discard"]);
    const never = page(<PayScreen />, "/wallet/mainnet/pay", "unlocked", [note("signed", 0)]);
    expect(never).toContain(EN["mw.p2.pay.sendIt"]);
    expect(never).toContain(EN["mw.track.discard"]);
    expect(page(<PayScreen />, "/wallet/mainnet/pay", "unlocked", [note("sent")])).not.toContain(EN["mw.p2.pay.openT"]);
  });
});

describe("the locked wallet", () => {
  it("hides every screen with people or sums; the key's own link, the menu, settings and set-up stay", () => {
    for (const s of ["", "/", "/pay", "/redeem", "/activity", "/person", "/reserve", "/topup", "/refund", "/fund", "/withdraw", "/anything"]) expect([s, hiddenWhenLocked("/wallet/mainnet" + s, "locked", true)]).toEqual([s, true]);
    for (const s of ["/receive", "/more", "/settings", "/setup"]) expect([s, hiddenWhenLocked("/wallet/mainnet" + s, "locked", true)]).toEqual([s, false]);
    expect(hiddenWhenLocked("/wallet/mainnet/pay", "unlocked", true)).toBe(false);
    expect(hiddenWhenLocked("/wallet/mainnet/pay", "none", false)).toBe(false);
    expect(hiddenWhenLocked("/wallet/mainnet/pay", "locked", false)).toBe(false); // the backup step comes first
  });

  it("asks for the passphrase, still shows who asks in an opened request, names nobody else", () => {
    const home = page(<LockedScreen />, "/wallet/mainnet", "locked", [note("sent")]);
    expect(home).toContain(EN["mw.p2.lock.h"]);
    expect(home).toContain('type="password"');
    expect(home).not.toMatch(/ERG|02c6/);
    expect(page(<LockedScreen />, `/wallet/mainnet/pay${request}`, "locked")).toContain("0.25");
  });

  it("every lock drops the reading signature of this tab, also with no wallet screen open", () => {
    const store = new Map<string, string>([[`${INBOX_TOKEN_KEY}.${ME}`, "x"], ["other", "y"]]);
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => { store.delete(k); }, key: (i: number) => [...store.keys()][i] ?? null, get length() { return store.size; } });
    let on = () => {}, status = "unlocked", subs = 0;
    const v = { subscribe: (f: () => void) => { on = f; subs++; return () => {}; }, getState: () => ({ status }) as VaultState };
    lockInboxWith(v); lockInboxWith(v);
    expect(subs).toBe(1);
    on(); expect(store.size).toBe(2);
    status = "locked"; on();
    expect([...store.keys()]).toEqual(["other"]);
    vi.unstubAllGlobals();
  });
});

describe("one word for each thing", () => {
  it("«залог» and «платёж» everywhere; the protocol's word once per deposit screen", () => {
    for (const [k, s] of Object.entries(RU)) if (k.startsWith("mw.")) {
      expect([k, /расписк|расписок|эмитент|погаш|погас|гасит/iu.test(s)]).toEqual([k, false]);
      if (/резерв(?!н)/iu.test(s)) expect(["mw.res.lede", "mw.dn.lede"]).toContain(k);
    }
    for (const [k, s] of Object.entries(EN)) if (k.startsWith("mw.")) {
      const text = s.replace(/\{\w+\}/g, "").replace(/#note=/, "");
      expect([k, /\bnotes?\b|\bissuers?\b/i.test(text)]).toEqual([k, false]);
      if (/\breserves?\b/i.test(text)) expect(["mw.res.lede", "mw.dn.lede"]).toContain(k);
    }
  });
});
