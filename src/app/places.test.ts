// The lit place of the top bar and the phone tab bar (src/app/chrome.tsx): two places, the wallet and Help. Everything
// that was in the menu before is on /about and opens at its old address.
import { describe, expect, it } from "vitest";
import { LIST } from "@/features/about/Page";
import { heightShown, placeOf, PLACES } from "./chrome";
import { routeFor } from "./routes";
import chrome from "./chrome.tsx?raw";

describe("lit place", () => {
  it("the menu is the wallet and Help", () => {
    expect(PLACES.map((p) => p.to)).toEqual(["/wallet/mainnet", "/help"]);
  });
  it("the mainnet wallet lights the wallet; the play-money wallet lights nothing", () => {
    for (const p of ["/wallet/mainnet", "/wallet/mainnet/", "/wallet/mainnet/pay", "/wallet/mainnet/receive"]) expect([p, placeOf(p)]).toEqual([p, "wallet"]);
    for (const p of ["/wallet", "/wallet/", "/wallet/pay", "/wallet/mainnetx", "/play", "/network/reserves", "/tracker/mainnet", "/learn/how", "/", "/about", "/kit"]) expect([p, placeOf(p)]).toEqual([p, null]);
    expect(placeOf("/help")).toBe("help");
  });
});

describe("what left the menu", () => {
  it("is on /about, which the footer opens", () => {
    expect(chrome.slice(chrome.indexOf("function Footer"))).toContain('to="/about"');
    const all = LIST.flatMap((g) => g.items.map(([, to]) => to));
    for (const to of ["/play", "/network", "/tracker/mainnet", "/learn", "/learn/faq", "/learn/developers", "/learn/circle", "/story"]) expect(all).toContain(to);
  });
  it("every old address still has its page", () => {
    for (const [p, id] of [["/play/free", "play"], ["/wallet/pay", "wallet"], ["/network/reserves", "network"], ["/tracker/practice", "tracker"], ["/learn/faq", "learn"], ["/kit", "kit"], ["/story", "home"], ["/", "front"]]) expect([p, routeFor(p)?.id]).toEqual([p, id]);
  });
});

describe("the Ergo block pill", () => {
  it("is hidden in the sandbox, where the town counts its own blocks, and on the plain pages", () => {
    for (const p of ["/play", "/play/free", "/wallet", "/wallet/", "/wallet/pay", "/wallet/mainnetx", "/", "/help", "/about", "/wallet/mainnet", "/wallet/mainnet/receive"]) expect([p, heightShown(p)]).toEqual([p, false]);
  });
  it("shows on the pages about the chain and the protocol", () => {
    for (const p of ["/network", "/tracker/mainnet", "/learn/how", "/kit"]) expect([p, heightShown(p)]).toEqual([p, true]);
  });
});
