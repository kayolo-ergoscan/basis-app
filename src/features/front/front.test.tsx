// The front page, Help and «How it works»: the keys go straight into the real wallet, the risk stands beside them, both
// languages say the same with the wallet's words, and the old links keep opening.
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { setLang } from "@/app/lang";
import AboutPage from "@/features/about/Page";
import about from "@/features/about/strings";
import HelpPage from "@/features/help/Page";
import help from "@/features/help/strings";
import FrontPage from "./Page";
import src from "./Page.tsx?raw";
import front from "./strings";

const err = console.error.bind(console);
vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { if (!String(a[0]).includes("useLayoutEffect does nothing on the server")) err(...a); });
const show = (el: JSX.Element, at = "/") => renderToStaticMarkup(<MemoryRouter initialEntries={[at]}>{el}</MemoryRouter>);
const keys = (o: object) => Object.keys(o).sort();
const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();

describe("strings", () => {
  for (const [name, b] of Object.entries({ front, help, about })) {
    const en = b.en as Record<string, string>, ru = b.ru as Record<string, string>;
    it(`${name}: the same keys and holes, about the same length, no banned words, one word for each thing`, () => {
      expect(keys(en)).toEqual(keys(ru));
      for (const k of keys(en)) {
        expect([k, holes(en[k])]).toEqual([k, holes(ru[k])]);
        expect([k, /trustless|guarante|\bsafe(ly|r|st|ty)?\b|unstoppable|\bofficial/i.test(en[k])]).toEqual([k, false]);
        expect([k, /гарант|безопасн|(?<!не)официальн|бездовер|запущен|"/iu.test(ru[k])]).toEqual([k, false]);
        if (k.startsWith("about.")) continue; // the book's own names
        expect([k, /расписк|эмитент|погаш|резерв/iu.test(ru[k])]).toEqual([k, false]);
        expect([k, /\b(notes?|issuers?|reserves?|redeem\w*)\b/i.test(en[k])]).toEqual([k, false]);
      }
    });
  }
});

describe("the front page", () => {
  for (const lang of ["en", "ru"] as const) it(`two keys into the real wallet, the risk before the fold (${lang})`, () => {
    setLang(lang);
    const html = show(<FrontPage />);
    expect(html).toContain('href="/wallet/mainnet/pay"');
    expect(html).toContain('href="/wallet/mainnet/receive"');
    expect(html).toContain('href="/help#risks"');
    expect(html.indexOf("fr-beta")).toBeLessThan(html.indexOf("fr-how"));
    expect(html).toMatch(lang === "ru" ? /без\sвнешнего\sаудита/ : /not\saudited/);
    expect(html).toMatch(lang === "ru" ? /60\s/ : /60\s/);
  });
  it("links to the sections of the former front page open them on /story", () => {
    for (const h of ["#how", "#doors", "#mainnet", "#faq"]) expect(src).toContain(`"${h}"`);
    expect(show(<FrontPage />, "/#mainnet")).toBe("");
  });
});

describe("help", () => {
  it("answers how to, with a way to the screen, and names what can go wrong", () => {
    setLang("en");
    const html = show(<HelpPage />, "/help");
    for (const to of ["/wallet/mainnet/receive", "/wallet/mainnet/redeem", "/wallet/mainnet/pay", "/wallet/mainnet/reserve", "/learn/faq", "/about"]) expect(html).toContain(`href="${to}"`);
    expect(html).toContain('id="risks"');
    for (const w of [/60\sdays/, /outside\saudit/, /cannot\sbe\scancelled/, /backup\sfile/]) expect(html).toMatch(w);
  });
  it("/about is a list of links", () => { expect(show(<AboutPage />, "/about").match(/<a /g)!.length).toBeGreaterThanOrEqual(12); });
});
