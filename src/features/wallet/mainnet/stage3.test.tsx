// Stage 3: the rest of the wallet in the new look. What must not get lost on the way: every warning is read before the
// money moves, the review speaks of what is signed, a new key goes to its backup, and nobody is asked about tokens they do not have.
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { addI18n, setLang } from "@/app/lang";
import type { MainnetVault, VaultState } from "@/mainnet/vault";
import strings from "./strings";
import { MwCtx } from "./ctx";
import { denomOfSlug } from "@/mainnet/tx";
import { DenomSwitch } from "./denom";
import { BackupFirst } from "./gate";
import { Before } from "./Reserve";
import { Track } from "./ui";
import page from "./Page.tsx?raw";
import refund from "./Refund.tsx?raw";
import reserve from "./Reserve.tsx?raw";
import start from "./Start.tsx?raw";
import topup from "./TopUp.tsx?raw";
import withdraw from "./Withdraw.tsx?raw";

const ME = "02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9";
const EN = strings.en as Record<string, string>, RU = strings.ru as Record<string, string>;

beforeAll(() => {
  const err = console.error.bind(console);
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { if (!String(a[0]).includes("useLayoutEffect does nothing on the server")) err(...a); });
  addI18n(strings);
  setLang("en");
});

const show = (el: JSX.Element, backedUp = true) => renderToStaticMarkup(
  <MemoryRouter><MwCtx.Provider value={{ vault: {} as MainnetVault, entries: [], height: 1923300, me: { pub: ME, address: "9gQojEoYr8vjJyG1jQS5EAZ3Pupun6DbojoyDESvCZYi3M9VyYF", tree: "0008cd" + ME },
    state: { status: "unlocked", backedUp, lockReason: null, missing: [], persisted: true, v: 1, key: { pub: ME, address: "9g" } } as unknown as VaultState }}>{el}</MwCtx.Provider></MemoryRouter>);

describe("the risks come before the money", () => {
  it("before a deposit: beta without an audit, about 60 days to take it back, what the tracker may do", () => {
    const html = show(<Before />);
    for (const k of ["mw.p3.before.beta", "mw.res.lock", "mw.honest.b"]) expect(html).toContain(EN[k]);
    expect(EN["mw.p3.before.beta"]).toMatch(/audit/);
    expect(RU["mw.p3.before.beta"]).toMatch(/аудит/);
    expect(RU["mw.res.lock"]).toMatch(/60/);
    for (const s of [reserve, topup]) expect(s).toContain("<Before");
  });

  it("a refund keeps its five warnings, the switch that waits for them and the last alarm beside the signature", () => {
    const at = [1, 2, 3, 4, 5].map((n) => refund.indexOf(`t("mw.ref.warn${n}")`));
    expect(at.every((x) => x > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(refund).toMatch(/disabled=\{[^}]*!understood/);
  });

  it("the backup screen says the four things about a key in the browser", () => {
    const html = show(<BackupFirst />, false);
    for (const k of ["mw.warn.small", "mw.warn.key", "mw.warn.storage", "mw.warn.experimental"]) expect(html).toContain(EN[k].replace(/'/g, "&#x27;"));
  });
});

describe("the reviews", () => {
  it("each asks for the passphrase and a held key, and shows the transaction itself", () => {
    for (const s of [reserve, topup, refund, withdraw]) {
      expect(s).toContain("<TxReview");
      expect(s).toMatch(/ hold(=| )/);
      expect(s).toMatch(/phase\.tx|tx=\{/);
    }
    expect(withdraw).toContain('t("mw.p3.final")');
  });
});

describe("a newcomer", () => {
  it("goes from a new key straight to its backup", () => {
    expect(start).toContain("made.now");
    expect(page).toMatch(/made\.now[^\n]*backedUp/);
  });

  it("the road marks one step as now", () => {
    const html = show(<Track road="pay" at={1} />);
    expect(html.match(/aria-current="step"/g)).toHaveLength(1);
    for (const l of [EN, RU]) for (const r of ["get", "pay"]) for (const i of [0, 1, 2]) expect(l[`mw.p3.track.${r}${i}`]).toBeTruthy();
  });

  it("is not asked about tokens; a link that names one still shows the switch", () => {
    expect(show(<DenomSwitch value="erg" onChange={() => {}} />)).toBe("");
    expect(show(<DenomSwitch value={denomOfSlug("sigusd")!} onChange={() => {}} />)).toContain("SigUSD");
  });
});
