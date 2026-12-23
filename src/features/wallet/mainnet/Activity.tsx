// /wallet/mainnet/activity — the journal of this key: every signed T1, top-up, refund step, note (with its receipt link
// again once the tracker took it, on the newest note per receiver and denomination only), redemption and withdrawal,
// newest first, with its state, its id on ergoscan.me, and the actions an open entry offers (send the same bytes again,
// discard one that was provably never sent). The journal lives in this browser only. Each amount is in its entry's own
// denomination (meta.denom: ERG when absent); a denomination filter shows one at a time, nothing is summed.
import { useMemo, useState } from "react";
import { useLang, useT } from "@/app/lang";
import { Icon, Key, Lamp, Seg, short, type LampState, int } from "@/ui";
import type { JournalEntry, JournalState } from "@/mainnet/vault";
import { WALLET_DENOMS, denomSymbol, p2pkAddress, type Denomination } from "@/mainnet/tx";
import { useMw } from "./ctx";
import { useWatchList } from "./data";
import { EntryProgress } from "./send";
import { submitEntry } from "./Redeem";
import { ReceiptCard, receiptOf } from "./Pay";
import { ChainLink, Flow, LastAnswer, personLabel } from "./ui";
import { Amt, UNKNOWN_DENOM, entryAmtText, entryDenom } from "./denom";

/** A note whose receipt the receiver can use: the tracker took it (not refused, not given up, not only signed). */
const RECEIPT_STATES: ReadonlySet<JournalState> = new Set(["sent", "mempool", "confirmed", "final"]);

/** The newest such note per receiver and denomination (by its signed timestamp): an older one's receipt promises a
 *  smaller total that the newer one already includes, so only the newest offers its receipt (review L5). */
export function newestNotes(entries: readonly JournalEntry[]): Set<string> {
  const best = new Map<string, { id: string; ts: bigint }>();
  for (const e of entries) {
    if (e.kind !== "note" || !RECEIPT_STATES.has(e.state) || typeof e.meta.to !== "string" || typeof e.meta.ts !== "string") continue;
    const d = entryDenom(e);
    if (d === UNKNOWN_DENOM) continue;
    let ts: bigint;
    try { ts = BigInt(e.meta.ts); } catch { continue; }
    const k = `${e.pub}|${e.meta.to}|${d}`;
    const b = best.get(k);
    if (!b || ts > b.ts) best.set(k, { id: e.id, ts });
  }
  return new Set([...best.values()].map((x) => x.id));
}

const LAMP: Record<JournalState, LampState> = { signed: "signed", sent: "tracked", mempool: "tracked", confirmed: "tracked", final: "committed", failed: "alarm", abandoned: "off" };

/** The amount an entry moved, in its own denomination (a note: what this payment added). */
export function amountOf(e: JournalEntry): bigint {
  const v = e.kind === "note" ? e.meta.added ?? e.meta.total : e.kind === "redeem" ? e.meta.payout : e.meta.amount;
  try { return BigInt(String(v ?? "0")); } catch { return 0n; }
}

const totalOf = (e: JournalEntry): bigint => { try { return BigInt(String(e.meta.total ?? "0")); } catch { return 0n; } };

/** «23 Dec, 14:05» in the page's language and the reader's own time. */
export const dayTime = (ms: number, lang: string): string => new Intl.DateTimeFormat(lang === "ru" ? "ru" : "en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(ms);

/** Another key's reserve is named by its owner's address, never the raw key (review 1). */
function addressOf(pub: string): string {
  try { return /^0[23][0-9a-f]{64}$/.test(pub) ? p2pkAddress(pub) : ""; } catch { return ""; }
}

function Row({ e, newest, names }: { e: JournalEntry; newest: boolean; names: ReadonlyMap<string, string> }) {
  const t = useT();
  const { lang } = useLang();
  const { vault, height } = useMw();
  const [open, setOpen] = useState(false);
  const d = entryDenom(e);
  const usable = e.kind === "note" && RECEIPT_STATES.has(e.state) && d !== UNKNOWN_DENOM;
  const receipt = open && usable && newest ? receiptOf(e) : null;
  const who = e.kind === "note" ? String(e.meta.to ?? "") : e.kind === "redeem" ? String(e.meta.issuer ?? "") : e.kind === "withdraw" ? String(e.meta.to ?? "") :
    e.kind === "topup" && e.meta.own === false ? addressOf(String(e.meta.owner ?? "")) : "";
  return (
    <li className="mw-act">
      <button type="button" className="pw-row" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Lamp state={LAMP[e.state]} size={10} />
        <span className="pw-row-t">
          <b>{t(`mw.kind.${e.meta.combine === true ? "combine" : e.kind}`)}{who ? ` · ${names.get(who) ?? (/^0[23][0-9a-f]{64}$/.test(who) ? personLabel(who) : short(who, 6, 4))}` : ""}</b>
          <small>{t(`mw.state.${e.state}`)} · {dayTime(e.createdAt, lang)}</small>
        </span>
        {e.kind !== "refund-start" && <span className="pw-row-v"><Amt raw={amountOf(e)} denom={entryDenom(e)} sign={e.kind === "redeem" ? "favour" : "none"} tone={e.kind === "redeem" ? "up" : undefined} /></span>}
        <Icon name="down" size={16} />
      </button>
      {open && (
        <div className="mw-act-b">
          {e.kind === "note" ? (
            <>
              <p className="t-small">{t("mw.act.noteLine", { total: entryAmtText(t, totalOf(e), d), ts: String(e.meta.ts ?? "—") })}</p>
              {/* the receipt of a note the tracker took, again: the receiver imports it to see and redeem the note */}
              {receipt && <ReceiptCard r={receipt} />}
              {usable && !newest && <p className="t-small mw-dim">{t("mw.act.replaced", { sym: denomSymbol(d) })}</p>}
            </>
          ) : (
            <EntryProgress vault={vault} entry={e} tip={height} />
          )}
          {e.kind === "redeem" && e.state === "signed" && <Key size="sm" onClick={() => void submitEntry(vault, e)}>{t("mw.red.submitAgain")}</Key>}
          {e.txId && <p className="t-small">{t("mw.track.tx")} <ChainLink kind="tx" id={e.txId} />{e.inclusionHeight !== null && <> · {t("mw.track.inBlock", { h: int(e.inclusionHeight) })}</>}</p>}
          {e.error && <LastAnswer error={e.error} />}
          <p className="t-small mw-dim">{t("mw.act.attempts", { n: e.sendAttempts })}</p>
        </div>
      )}
    </li>
  );
}

/** Three filters, as in any wallet (clear round 26.11): everything, what came to the key (redeemed to Ergo, a reserve
 *  refunded), what left it (notes, withdrawals, a reserve made or added to). The refund's start moves no money: it is
 *  under «All». */
type Filter = "all" | "in" | "out";
const IN_KINDS: ReadonlySet<string> = new Set(["redeem", "refund-end"]);
const OUT_KINDS: ReadonlySet<string> = new Set(["note", "withdraw", "t1", "topup"]);
export const inFilter = (f: Filter, e: Pick<JournalEntry, "kind">): boolean => f === "all" || (f === "in" ? IN_KINDS.has(e.kind) : OUT_KINDS.has(e.kind));

export function ActivityScreen() {
  const t = useT();
  const { me, entries } = useMw();
  const [f, setF] = useState<Filter>("all");
  const [d, setD] = useState<Denomination | "all">("all");
  const mine = useMemo(() => (me ? entries.filter((e) => e.pub === me.pub && (d === "all" || entryDenom(e) === d)) : []), [entries, me, d]);
  const newest = useMemo(() => newestNotes(entries), [entries]);
  const anyToken = useMemo(() => !!me && entries.some((e) => e.pub === me.pub && entryDenom(e) !== "erg"), [entries, me]);
  const all = useMemo(() => (me ? entries.filter((e) => e.pub === me.pub) : []), [entries, me]);
  const shown = mine.filter((e) => inFilter(f, e));
  const [watch] = useWatchList(me?.pub ?? null);
  const names = useMemo(() => new Map(watch.flatMap((w) => (w.name ? [[w.pk, w.name] as const] : []))), [watch]);
  return (
    <Flow title={t("mw.act.h")} lede={t("mw.act.lede")}>
      {all.length > 0 && <Seg ariaLabel={t("mw.act.filter")} value={f} onChange={setF} options={(["all", "in", "out"] as Filter[]).map((v) => ({ value: v, label: t(`mw.act.f.${v}`) }))} />}
      {anyToken && <Seg ariaLabel={t("mw.dn.aria")} value={d} onChange={setD} options={[{ value: "all" as const, label: t("mw.act.f.all") }, ...WALLET_DENOMS.map((x) => ({ value: x, label: denomSymbol(x) }))]} />}
      {shown.length === 0 ? <div className="pw-none"><p><b>{t("mw.act.emptyT")}</b></p><p>{t(all.length ? "mw.p3.act.noneB" : "mw.act.emptyB")}</p></div> : <ul className="pw-rows mw-acts">{shown.map((e) => <Row key={e.id} e={e} newest={newest.has(e.id)} names={names} />)}</ul>}
    </Flow>
  );
}
