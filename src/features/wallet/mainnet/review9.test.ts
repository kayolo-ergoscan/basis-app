// The round 9 review's fixes (second commit): the rent note's tone and rounding, the reserve's first box checked
// before a build is asked for, the «point» reason in its own contexts, the home's token polling, and the RU words of
// the receiver's side («забрать», not «гасить»).
import { describe, expect, it } from "vitest";
import { WALLET_DENOMS, type Denomination } from "@/mainnet/tx";
import strings from "./strings";
import { rentTone, shortRounded } from "./rent";
import redeemSrc from "./Redeem.tsx?raw";
import receiveSrc from "./Receive.tsx?raw";
import startSrc from "./Start.tsx?raw";
import peopleSrc from "./People.tsx?raw";
import { pairsToAsk } from "./people";

const EN = strings.en as Record<string, string>;
const RU = strings.ru as Record<string, string>;

describe("rent note (item 3)", () => {
  it("is calm while the first charge is years away, even when the whole box is at stake", () => {
    expect(rentTone({ whole: true, due: "far" })).toBe("calm");
    expect(rentTone({ whole: false, due: "far" })).toBe("calm");
    expect(rentTone({ whole: false, due: "soon" })).toBe("policy");
    expect(rentTone({ whole: true, due: "soon" })).toBe("alarm");
    expect(rentTone({ whole: false, due: "now" })).toBe("alarm");
  });

  it("rounds what the box lacks up to 0.01 ERG", () => {
    expect(shortRounded(583_750_001n)).toBe(590_000_000n);
    expect(shortRounded(590_000_000n)).toBe(590_000_000n);
    expect(shortRounded(1n)).toBe(10_000_000n);
    expect(shortRounded(0n)).toBe(0n);
  });

  it("leads with the 4 years and says that any move restarts the clock", () => {
    for (const k of ["mw.rent.fee", "mw.rent.whole", "mw.rent.wholeTok"]) {
      expect([k, EN[k].startsWith("≈ 4 years, if the box never moves")]).toEqual([k, true]);
      expect([k, RU[k].startsWith("≈ 4 года, если бокс не двигать")]).toEqual([k, true]);
    }
    expect(EN["mw.rent.clock"]).toMatch(/^Any move restarts the clock/);
    expect(RU["mw.rent.clock"]).toMatch(/^Любое движение начинает отсчёт заново/);
    expect(EN["mw.rent.coverCap"]).toContain("{switch}");
  });
});

describe("redeem (item 5)", () => {
  it("checks the reserve's first box before POST /redemption/build, and again on what was built", () => {
    const body = redeemSrc.slice(redeemSrc.indexOf("async function prepare("));
    const pre = body.indexOf("rootRefused(preNft");
    const build = body.indexOf("net().build(body");
    expect(pre).toBeGreaterThan(0);
    expect(build).toBeGreaterThan(pre);
    expect(body.indexOf("rootRefused(rootNft")).toBeGreaterThan(build);
  });
});

describe("the «point» reason in its own contexts (item 1, item 8)", () => {
  it("adding a payer and the seed's expected address have their own words", () => {
    expect(receiveSrc).toContain('key.reason === "point" ? t("mw.recv.addPoint")');
    expect(startSrc).toContain('match.reason === "point" ? t("mw.start.seedExpectPoint")');
    for (const k of ["mw.recv.addPoint", "mw.start.seedExpectPoint"]) expect([k, !!EN[k] && !!RU[k]]).toEqual([k, true]);
  });
});

describe("home polling (item 6)", () => {
  it("reads a token pair only while the tracker takes that token", () => {
    // the payers (people.ts; more in people.test.ts) and the receivers of this key's notes (People.tsx)
    const token = WALLET_DENOMS[1] as Denomination;
    const watch = [{ pk: "02" + "11".repeat(32), name: null, addedAt: 1, receipt: null, tokens: [{ denom: token, receipt: null }] }];
    expect(pairsToAsk(watch, null, new Set<Denomination>(["erg"])).map((x) => x.denom)).toEqual(["erg"]);
    expect(pairsToAsk(watch, null, new Set<Denomination>(["erg", token])).map((x) => x.denom)).toEqual(["erg", token]);
    expect(peopleSrc).toContain("d !== UNKNOWN_DENOM && served.has(d) ?");
  });
});

describe("RU: the receiver's side speaks of «забрать» (item 1)", () => {
  it("none of these says «гасить» / «погасить» / «погашено»", () => {
    const keys = ["mw.vault.reopen-blocked", "mw.err.reopenBlocked", "mw.pay.to.point", "mw.red.rootUnclean", "mw.home.oweRedeemed", "mw.start.receiveOnly", "mw.dn.redPending", "mw.recv.addPoint"];
    for (const k of keys) expect([k, /гаси|гасит|погаси|погашено|гасится/iu.test(RU[k] ?? "")]).toEqual([k, false]);
    expect(RU["mw.home.oweRedeemed"]).toBe("забрано {amount}");
  });
});
