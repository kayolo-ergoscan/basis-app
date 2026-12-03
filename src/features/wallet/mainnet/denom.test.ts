// What a token T1 or top-up gives back to the key, as the review shows it: read from the transaction's own outputs at
// P2PK(owner), every token (SigUSD, rsADA and any other the spent boxes held), never only the reserve's.
import { describe, expect, it } from "vitest";
import { FEE_TREE_HEX, TOKEN_RESERVE_TREE_HEX, p2pkTree, type UnsignedTx } from "@/mainnet/tx";
import { tokenReserveAddress } from "@/mainnet/tx";
import { UNKNOWN_DENOM, backToKey, entryAmtText, entryDenom, servedDenoms, servedTokens, unknownDenomOf } from "./denom";

const OWNER = `02${"4a".repeat(32)}`;
const SIG = "03faf2cb329f2e90d6d23b58d91bbb6c046aa143261cc21f52fbe2824bfcbf04";
const RSA = "e023c5f382b6e96fbd878f6811aac73345489032157ad5affb84aefd4956c297";
const out = (ergoTree: string, value: bigint, tokens: { tokenId: string; amount: bigint }[] = []) => ({ value, ergoTree, creationHeight: 1, tokens, registers: [] });

describe("backToKey", () => {
  it("sums the key's outputs, ERG and each token apart; the reserve, the fee and other keys are not change", () => {
    const tx: UnsignedTx = { inputs: [], dataInputs: [], outputs: [
      out(TOKEN_RESERVE_TREE_HEX, 2_000_000n, [{ tokenId: "ab".repeat(32), amount: 1n }, { tokenId: SIG, amount: 250n }]),
      out(p2pkTree(OWNER), 2_000_000n, [{ tokenId: SIG, amount: 4_750n }, { tokenId: RSA, amount: 150_000_000n }]),
      out(p2pkTree(OWNER), 1_000_000n, [{ tokenId: "ee".repeat(32), amount: 7n }, { tokenId: SIG, amount: 1n }]),
      out(FEE_TREE_HEX, 1_000_000n),
      out(p2pkTree(`03${"5b".repeat(32)}`), 9_000_000n, [{ tokenId: SIG, amount: 9n }]),
    ] };
    expect(backToKey(tx, OWNER)).toEqual({ erg: 3_000_000n, tokens: [{ tokenId: SIG, amount: 4_751n }, { tokenId: RSA, amount: 150_000_000n }, { tokenId: "ee".repeat(32), amount: 7n }] });
    expect(backToKey({ ...tx, outputs: tx.outputs.slice(0, 1) }, OWNER)).toEqual({ erg: 0n, tokens: [] });
  });
});

describe("a link's denomination the wallet does not know (review LOW-4)", () => {
  it("is named, never read as ERG; ERG, SigUSD, rsADA and no d pass", () => {
    expect(unknownDenomOf("?d=dogecoin", "")).toBe("dogecoin");
    expect(unknownDenomOf("", "#issuer=02ab&d=usdt")).toBe("usdt");
    expect(unknownDenomOf("?nft=ab&d=SIGUSD", "")).toBeNull();
    for (const ok of ["", "?d=", "?d=erg", "?d=sigusd", "?d=rsada"]) expect(unknownDenomOf(ok, "")).toBeNull();
    expect(unknownDenomOf("", "#to=02ab&amount=5&d=rsada")).toBeNull();
    // either place: a known query does not hide an unknown fragment
    expect(unknownDenomOf("?d=sigusd", "#d=nope")).toBe("nope");
  });
});

describe("a journal entry's denomination (second review LOW-4)", () => {
  const e = (denom?: unknown) => ({ meta: denom === undefined ? {} : { denom } });
  it("ERG when absent or erg; a pinned token as itself; anything else unknown, never ERG", () => {
    expect(entryDenom(e())).toBe("erg");
    expect(entryDenom(e("erg"))).toBe("erg");
    expect(entryDenom(e(`token:${SIG}`))).toBe(`token:${SIG}`);
    expect(entryDenom(e(`token:${RSA}`))).toBe(`token:${RSA}`);
    for (const bad of [`token:${"03".repeat(32)}`, `token:${SIG.toUpperCase()}`, "token:", "sigusd", "ERG", 7, null]) expect(entryDenom(e(bad))).toBe(UNKNOWN_DENOM);
  });
  it("an unknown entry's amount is never shown, only the words", () => {
    const t = (k: string) => `<${k}>`;
    expect(entryAmtText(t, 1_250n, UNKNOWN_DENOM)).toBe("<mw.dn.unknownAmt>");
    expect(entryAmtText(t, 1_250n, `token:${SIG}`)).toMatch(/^12.50\sSigUSD$/);
  });
});

describe("servedTokens (round 9: the tracker takes ERG reserves only since 3 December 2026)", () => {
  it("lists only the wallet's tokens the tracker names, under the contract the wallet builds; nothing while unknown", () => {
    expect(servedTokens(null)).toEqual([]);
    expect(servedTokens({ tokens: [], tokenP2s: tokenReserveAddress() })).toEqual([]);
    expect(servedTokens({ tokens: [SIG, RSA], tokenP2s: tokenReserveAddress() }).map((x) => x.symbol)).toEqual(["SigUSD", "rsADA"]);
    expect(servedTokens({ tokens: [RSA, "ab".repeat(32)], tokenP2s: tokenReserveAddress() }).map((x) => x.symbol)).toEqual(["rsADA"]);
    expect(servedTokens({ tokens: [SIG], tokenP2s: "another-contract" })).toEqual([]);
  });

  it("the home polls ERG pairs always and a token's pairs only while it is served (round 9 review, item 6)", () => {
    expect([...servedDenoms(null)]).toEqual(["erg"]);
    expect([...servedDenoms({ tokens: [], tokenP2s: tokenReserveAddress() })]).toEqual(["erg"]);
    expect([...servedDenoms({ tokens: [SIG], tokenP2s: "another-contract" })]).toEqual(["erg"]);
    expect([...servedDenoms({ tokens: [RSA], tokenP2s: tokenReserveAddress() })]).toEqual(["erg", `token:${RSA}`]);
  });
});
