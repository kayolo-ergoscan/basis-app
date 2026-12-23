// The denomination of the mainnet screens: ERG, SigUSD or rsADA. It is part of the address (`?d=sigusd`, ERG when
// absent), so a link names it and Back keeps it; the switch on Reserve, Top up, Refund, Pay, Receive and Redeem sets it.
// Amounts of one denomination are only ever shown and added up in that denomination: a SigUSD figure is never next to
// an ERG total as if they were one sum. Token decimals are pinned in tx/tokens.ts, never read from the tracker.
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { useT } from "@/app/lang";
import { Callout, Key, Num, Seg, units } from "@/ui";
import { dpOfUnits, fragmentOf } from "@/mainnet/flows";
import { RESERVE_TOKENS, WALLET_DENOMS, denomDecimals, denomOfSlug, denomSlug, denomSymbol, mergedTokens, p2pkTree, reserveTokenById, reserveTokenOf, tokenIdOf, tokenReserveAddress, type Denomination, type ReserveToken, type Token, type UnsignedTx } from "@/mainnet/tx";
import { useMw } from "./ctx";
import { R, useResource } from "./data";
import { useInboxSeen } from "./useInbox";
import { Erg, ergText } from "./ui";

/** The screen's denomination from `?d=` (absent: ERG), and a setter that keeps the other parameters. An unknown `?d=`
 *  never reaches a screen: DenomGuard shows it instead (review LOW-4), so the ERG fallback here is never shown. */
export function useDenom(): [Denomination, (d: Denomination) => void] {
  const [sp, setSp] = useSearchParams();
  const d = denomOfSlug(sp.get("d")) ?? "erg";
  const set = useCallback((n: Denomination) => {
    setSp((cur) => {
      const next = new URLSearchParams(cur);
      if (n === "erg") next.delete("d"); else next.set("d", denomSlug(n));
      return next;
    }, { replace: true });
  }, [setSp]);
  return [d, set];
}

/** Runs `fn` when the screen's denomination changes under a mounted screen (the nav or a link changed ?d=), not on
 *  the first render. */
export function useOnDenomChange(denom: Denomination, fn: () => void) {
  const seen = useRef(denom);
  useEffect(() => {
    if (seen.current === denom) return;
    seen.current = denom;
    fn();
  }, [denom]); // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * A screen's phase tied to its denomination (second review LOW-5): when ?d= changes under a mounted screen (the nav
 * drops ?d=, a link sets it), the phase goes back to `initial` (and `onChange` resets the rest), and the setter that
 * async work captured under the old denomination no longer writes. So a review built for one denomination never
 * shows, or is signed, under another.
 */
export function useDenomPhase<P>(denom: Denomination, initial: P, onChange?: () => void): [P, (p: P) => void] {
  const [phase, setPhaseRaw] = useState<P>(initial);
  const now = useRef(denom);
  now.current = denom;
  useOnDenomChange(denom, () => { setPhaseRaw(initial); onChange?.(); });
  const set = useCallback((p: P) => { if (now.current === denom) setPhaseRaw(p); }, [denom]);
  return [phase, set];
}

/** The `d` a link names (`?d=`, or `#…&d=` of a request or redeem link) when it is not ERG, SigUSD or rsADA; else null. */
export function unknownDenomOf(search: string, hash: string): string | null {
  for (const asked of [new URLSearchParams(search).get("d") ?? "", fragmentOf(hash).d ?? ""]) {
    if (asked.trim() !== "" && denomOfSlug(asked) === null) return asked;
  }
  return null;
}

/**
 * Around the mainnet screens: a link with a denomination the wallet does not know shows that, and nothing else (no
 * amounts, no actions), instead of falling back to ERG (review LOW-4).
 */
export function DenomGuard({ children }: { children: ReactNode }) {
  const t = useT();
  const loc = useLocation();
  const unknown = unknownDenomOf(loc.search, loc.hash);
  if (unknown === null) return <>{children}</>;
  return (
    <div className="mw-grid">
      <div className="mw-main">
        <Callout tone="alarm" title={t("mw.dn.unknownT")}>
          <p>{t("mw.dn.unknownB", { d: unknown.slice(0, 40) })}</p>
          <Key size="sm" to="/wallet/mainnet">{t("mw.dn.unknownHome")}</Key>
        </Callout>
      </div>
    </div>
  );
}

/** `?d=…` for a link to another screen in this denomination ("" for ERG: ERG links stay what they were). */
export const denomQuery = (d: Denomination, lead: "?" | "&" = "?"): string => (d === "erg" ? "" : `${lead}d=${denomSlug(d)}`);

/** Whether this key has anything in a token: a deposit the tracker lists under it, a payment to it, an entry of its
 *  journal, or tokens at its address. Only from what the wallet has read already: nothing is asked for this. */
export function useHasTokens(): boolean {
  const { me, entries } = useMw();
  const listed = useResource(me ? R.reservesOf(me.pub) : null, { enabled: false }).value;
  const seen = useInboxSeen(me?.pub ?? "");
  const un = useResource(me ? R.unspent(me.address, me.tree) : null, { enabled: false }).value;
  if (!me) return false;
  return (listed ?? []).some((r) => r.owner === me.pub && r.token !== null) || seen.some((x) => x.denom !== "erg")
    || entries.some((e) => e.pub === me.pub && entryDenom(e) !== "erg")
    || (un?.boxes ?? []).some((b) => b.box.tokens.some((x) => reserveTokenById(x.tokenId)));
}

/** The three denominations as a switch: only for a key that has something in a token, or a link that names one (`?d=`).
 *  Everybody else pays in ERG and is not asked. `disabled`: while something is being prepared or signed. */
export function DenomSwitch({ value, onChange, disabled, note, send }: { value: Denomination; onChange: (d: Denomination) => void; disabled?: boolean; /** "Note in" (Receive, Redeem), not "Reserve in" */ note?: boolean; /** "Send" (Withdraw): what leaves the key, no reserve */ send?: boolean }) {
  const t = useT();
  const has = useHasTokens();
  if (!has && value === "erg") return null;
  return (
    <div className="mw-denoms">
      <span className="label">{t(send ? "mw.dn.labelSend" : note ? "mw.dn.labelNote" : "mw.dn.label")}</span>
      <Seg ariaLabel={t("mw.dn.aria")} value={value} onChange={(v) => { if (!disabled) onChange(v); }}
        options={WALLET_DENOMS.map((d) => ({ value: d, label: denomSymbol(d), title: send ? (d === "erg" ? "ERG" : t("mw.dn.sendTitle", { sym: denomSymbol(d), id: tokenIdOf(d)! })) : d === "erg" ? t("mw.dn.ergTitle") : t("mw.dn.tokenTitle", { sym: denomSymbol(d), id: tokenIdOf(d)! }) }))} />
    </div>
  );
}

/** An amount in its denomination, formatted like <Erg> (ERG: exactly <Erg>). A journal entry's denomination the
 *  wallet does not know shows no amount at all, only «unknown denomination» (second review LOW-4). */
export function Amt({ raw, denom, sign, tone }: { raw: bigint; denom: EntryDenom; sign?: "favour" | "owe" | "none"; tone?: "up" | "alarm" | "metal" | "dim" }) {
  const t = useT();
  if (denom === UNKNOWN_DENOM) return <span className="mw-dim">{t("mw.dn.unknownAmt")}</span>;
  if (denom === "erg") return <Erg nano={raw} sign={sign} tone={tone} />;
  const dec = denomDecimals(denom);
  return <Num value={raw} decimals={dec} dp={dpOfUnits(raw, dec)} unit={denomSymbol(denom)} sign={sign ?? "auto"} tone={tone} reveal />;
}

/** The same amount as text inside a sentence («12,5 SigUSD»). */
export const amtText = (raw: bigint, denom: Denomination): string =>
  denom === "erg" ? ergText(raw) : `${units(raw, denomDecimals(denom), dpOfUnits(raw, denomDecimals(denom)))} ${denomSymbol(denom)}`;

/** amtText for a journal entry's amount: no amount for a denomination the wallet does not know, only the words. */
export const entryAmtText = (t: (k: string) => string, raw: bigint, denom: EntryDenom): string =>
  denom === UNKNOWN_DENOM ? t("mw.dn.unknownAmt") : amtText(raw, denom);

/**
 * Whether the tracker takes reserves in this token now (GET /config/reserve-collateral lists it, and the token
 * contract it serves is the one pinned here). ERG: always. null while unknown (the first read, or a failed one).
 */
export type Served = { k: "yes" } | { k: "no" } | { k: "contract" } | { k: "unknown" };
export function useServed(denom: Denomination): Served {
  const token = tokenIdOf(denom);
  const c = useResource(token ? R.collateral() : null, { everyMs: 300_000 });
  if (token === null) return { k: "yes" };
  if (!c.value) return { k: "unknown" };
  if (c.value.tokenP2s !== tokenReserveAddress()) return { k: "contract" };
  return c.value.tokens.includes(token) ? { k: "yes" } : { k: "no" };
}

/** The wallet's tokens the tracker takes as reserve collateral now, under the token contract this wallet builds
 *  (round 9: none since 3 December 2026, when it went back to ERG only); empty while unknown. */
export function servedTokens(c: { tokens: readonly string[]; tokenP2s: string } | null): ReserveToken[] {
  if (!c || c.tokenP2s !== tokenReserveAddress()) return [];
  return RESERVE_TOKENS.filter((x) => c.tokens.includes(x.id));
}

/** The denominations whose pairs the home polls (round 9 review, item 6): ERG, and a token only while the tracker takes
 *  it (none since 3 December 2026; none while that is unknown), so the home sends no pair reads that cannot move. */
export function servedDenoms(c: { tokens: readonly string[]; tokenP2s: string } | null): ReadonlySet<Denomination> {
  return new Set<Denomination>(["erg", ...servedTokens(c).map((x) => `token:${x.id}` as const)]);
}

/** The Fund and Receive hint for token reserves: only for tokens the tracker takes now, so the page never offers a
 *  reserve the tracker would not follow (and nothing while it is asked). */
export function FundTokensHint() {
  const t = useT();
  const c = useResource(R.collateral(), { everyMs: 300_000 });
  const served = servedTokens(c.value);
  if (served.length === 0) return null;
  return <p className="t-small mw-dim">{t("mw.dn.fundTokens", { syms: served.map((x) => x.symbol).join(" / ") })}</p>;
}

/** What the screen says when the tracker does not take this token's reserves (yet), or serves another contract. */
export function NotServed({ served, denom }: { served: Served; denom: Denomination }) {
  const t = useT();
  if (served.k === "yes") return null;
  const sym = denomSymbol(denom);
  if (served.k === "unknown") return <p className="t-small mw-dim">{t("mw.dn.servedLoading", { sym })}</p>;
  return (
    <Callout tone="calm" title={served.k === "no" ? t("mw.dn.notServedT", { sym }) : t("mw.dn.contractT")}>
      {served.k === "no" ? t("mw.dn.notServedB", { sym }) : t("mw.dn.contractB")}
    </Callout>
  );
}

/** The token of a denomination this screen works in (null: ERG). Unknown tokens never reach here (useDenom). */
export const tokenOf = (d: Denomination): ReserveToken | null => reserveTokenOf(d) ?? null;

/** A journal entry's denomination the wallet does not know: a `meta.denom` that is not ERG, SigUSD or rsADA. */
export const UNKNOWN_DENOM = "unknown" as const;
export type EntryDenom = Denomination | typeof UNKNOWN_DENOM;

/**
 * The denomination a journal entry records (meta.denom; absent: ERG, as every entry before token reserves). Anything
 * else than ERG or a pinned token's `token:<id>` is UNKNOWN_DENOM (second review LOW-4): never read as ERG, never
 * shown with an amount, never asked of the tracker.
 */
export function entryDenom(e: { meta: Readonly<Record<string, unknown>> }): EntryDenom {
  const d = e.meta.denom;
  if (d === undefined || d === "erg") return "erg";
  return typeof d === "string" && reserveTokenOf(d) ? (d as Denomination) : UNKNOWN_DENOM;
}

/**
 * Tokens after an ERG amount in a review row (" · 47.50 SigUSD · 150 rsADA · 1 other token"): SigUSD and rsADA in
 * their own unit, any other token counted, never added to anything.
 */
export function TokensAfter({ tokens }: { tokens: readonly Token[] }) {
  const t = useT();
  const merged = mergedTokens([{ tokens: [...tokens] }]).filter((x) => x.amount > 0n);
  const pinned = merged.flatMap((x) => (reserveTokenById(x.tokenId) ? [{ d: `token:${x.tokenId}` as Denomination, amount: x.amount }] : []));
  const others = merged.length - pinned.length;
  return <>{pinned.map((p) => <Fragment key={p.d}> · <Amt raw={p.amount} denom={p.d} /></Fragment>)}{others > 0 && <> · {t("mw.dn.otherTokens", { n: others })}</>}</>;
}

/** What a transaction gives back to the key: its outputs at P2PK(owner), ERG and tokens (the change as built). */
export function backToKey(tx: UnsignedTx, owner: string): { erg: bigint; tokens: Token[] } {
  const tree = p2pkTree(owner);
  const outs = tx.outputs.filter((o) => o.ergoTree === tree);
  return { erg: outs.reduce((a, o) => a + o.value, 0n), tokens: mergedTokens(outs) };
}
