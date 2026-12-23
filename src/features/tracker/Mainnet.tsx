// /tracker/mainnet: one question for everybody: is ErgoScan's tracker working, and what is behind the promises on it.
//   the answer (its state, its last write to Ergo) over the town, whose clock tower lights when the real tracker writes;
//   promised against deposited; what happens to the money if it stops; the rest is folded under «Details»:
//   #reserves the deposits it serves, #lookup what it knows about a key (/key-status/{pk}), #inside its box and digests.
// Every figure is the tracker API's answer or the chain's; what is not known is said in words, never as a zero.
// Nothing here signs or sends; the sandbox's practice tracker has its own page.
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { useT } from "@/app/lang";
import { useTitle } from "@/app";
import type { Pulse } from "@/app/pulse";
import {
  EMPTY_DIGEST, OUR_TRACKER, OurTestReserveTag, explorer, isOurTestReserve, p2pkAddress, parseKeyInput, useAgo, useKeyLookup, useNow, useOurTracker,
  type KeyDenomination, type KeyStatus, type OurStatus, type OurView, type TrackedReserve,
} from "@/chain";
import {
  CopyButton, Empty, Field, Icon, int, Key, KeySeal, Lamp, NightScene, ratioPct, short, Table, TextInput, units, useIsPhone,
  type Column, type LampState,
} from "@/ui";
import { htime } from "./parts";

const DASH = "—";
const cx = (...a: (string | false | null | undefined)[]) => a.filter(Boolean).join(" ");
const HEARTBEAT = 720;

/** Smallest dp ≥ 2 that shows `raw` exactly: mainnet amounts are tiny, a fixed 2 dp would print 0.001 ERG as "0.00". */
function dpFor(raw: bigint, decimals: number, min = 2): number {
  if (decimals <= min) return decimals;
  let r = raw < 0n ? -raw : raw;
  let dp = decimals;
  while (dp > min && r % 10n === 0n) { r /= 10n; dp--; }
  return dp;
}
const amountOf = (raw: bigint, decimals: number): string => units(raw, decimals, dpFor(raw, decimals));
const ergStr = (nano: bigint): string => amountOf(nano, 9);
/** Debt and collateral cells: no debt reads "0 ERG", not "0.00 ERG". */
const sumOf = (raw: bigint, decimals: number): string => (raw === 0n ? "0" : amountOf(raw, decimals));

const LAMP: Record<OurStatus, LampState> = { connecting: "signed", live: "live", stale: "stale", unreachable: "off" };

function useErr() {
  const t = useT();
  return (e: OurView["error"]) => {
    if (!e) return "";
    if (e.kind === "unavailable") return t("chain.ours.err.unavailable", { status: e.status ?? DASH });
    if (e.kind === "http") return t("chain.ours.err.http", { message: e.message });
    return t(`chain.ours.err.${e.kind}`);
  };
}

/** "Answered 12 s ago · asked every 30 s while this tab is open" (or the saved answer's age, the wait). */
function Answer({ v }: { v: OurView }) {
  const t = useT();
  const ago = useAgo();
  const now = useNow(5_000);
  const parts: string[] = [];
  parts.push(v.answeredAt === null ? t("chain.ours.never") : t(v.cached ? "chain.ours.saved" : "chain.ours.answered", { ago: ago(v.answeredAt) }));
  const wait = v.backoffUntil !== null ? Math.ceil((v.backoffUntil - now) / 1000) : 0;
  parts.push(wait > 0 ? t("chain.ours.retry", { s: wait }) : t("chain.ours.every"));
  return <span className={cx("trk-m-ans", v.status === "unreachable" && "err")}>{parts.join(" · ")}</span>;
}

/** Promised and deposited, ERG only (tokens are counted, not added). Deposits do not stand in for each other: `short`
 *  counts those with more promised than they hold. Null until the tracker's list is here. */
export function promises(list: readonly TrackedReserve[] | null) {
  if (!list) return null;
  const erg = list.filter((r) => !r.token);
  return {
    count: list.length, tokens: list.length - erg.length,
    held: erg.reduce((n, r) => n + r.collateral, 0n), owed: erg.reduce((n, r) => n + r.debt, 0n),
    short: list.filter((r) => r.debt > r.collateral).length,
  };
}

const ourPulse = (p: Pulse) => p.source === "mainnet" && p.trackerId === OUR_TRACKER.nft;

/** The answer: works, silent, or late; when it last wrote to Ergo; how fresh this answer is. */
export function TrackerAnswer({ v }: { v: OurView }) {
  const t = useT();
  return (
    <div className="trs-say" data-status={v.status}>
      <h1><Lamp state={LAMP[v.status]} size={14} /><span>{t(`tracker.s.${v.status}`)}</span></h1>
      <p className="trs-lead">{t("tracker.s.what")}</p>
      <p className="trs-last">
        <span>{t("tracker.s.last")}</span>
        <b>{v.age !== null ? t("tracker.s.ago", { ago: htime(v.age, t.lang) }) : t(v.status === "connecting" ? "tracker.s.wait" : "tracker.s.unknown")}</b>
        {v.status === "live" && <small>{t("tracker.s.pace")}</small>}
      </p>
      <p className="trs-fresh"><Answer v={v} /></p>
    </div>
  );
}

/** How much is promised and how much lies under it: one vessel, the promised part marked in it. */
export function Vessel({ v }: { v: OurView }) {
  const t = useT();
  const ago = useAgo();
  const p = promises(v.reserves);
  const part = p && p.held > 0n ? Math.min(100, Number((p.owed * 1000n) / p.held) / 10) : p && p.owed > 0n ? 100 : 0;
  const none = <span className="trs-none">{t(v.reservesError || v.status === "unreachable" ? "tracker.s.unknown" : "tracker.s.wait")}</span>;
  return (
    <section className="trs-vessel" aria-label={t("tracker.s.vessel")}>
      <dl>
        <div><dt>{t("tracker.s.held")}</dt><dd>{p ? <><b className="num">{ergStr(p.held)}</b> ERG</> : none}</dd></div>
        <div className="owed"><dt>{t("tracker.s.owed")}</dt><dd>{p ? <><b className="num">{ergStr(p.owed)}</b> ERG</> : none}</dd></div>
      </dl>
      <div className={p ? "trs-bar" : "trs-bar off"} aria-hidden="true"><i style={{ width: `${part}%` }} /></div>
      {p && (
        <p>
          {p.count === 0 ? t("tracker.s.noDeposits") : <>{t.p("tracker.s.count", p.count)} {t("tracker.s.each")}</>}
          {p.tokens > 0 && <> {t.p("tracker.s.tokens", p.tokens)}</>}
        </p>
      )}
      {p && p.short > 0 && <p className="trs-short"><Icon name="warn" size={16} /><span>{t.p("tracker.s.short", p.short)}</span></p>}
      {v.reservesAt !== null && (v.reservesCached || v.reservesError !== null || v.status === "unreachable") && <p className="trs-old">{t("tracker.s.old", { ago: ago(v.reservesAt) })}</p>}
    </section>
  );
}

/** The folded parts; a link to one (#reserves, #lookup, #inside, or ?key=) opens it. */
const FOLDS = ["reserves", "lookup", "inside"] as const;

export default function MainnetPage() {
  const t = useT();
  const v = useOurTracker({ fees: true });
  const { hash, key: nav } = useLocation();
  const [params] = useSearchParams();
  const asked = params.get("key") ? "lookup" : hash.slice(1);
  const [open, setOpen] = useState<Record<string, boolean>>(() => ({ [asked]: true }));
  useEffect(() => { if (asked) setOpen((o) => ({ ...o, [asked]: true })); }, [asked, nav]);
  useTitle(t("tracker.m.title"));
  const body = {
    reserves: <Reserves v={v} />,
    // a lookup asked by a link waits for the reserves answer, so the page above it no longer grows
    lookup: <KeyLookup ready={v.reserves !== null || v.reservesError !== null || v.status === "unreachable"} />,
    inside: <Inside v={v} />,
  };
  return (
    <>
      <section className="trs">
        <div className={v.status === "live" ? "trs-town" : "trs-town dim"} aria-hidden="true"><NightScene towerFilter={ourPulse} /></div>
        <div className="container trs-in"><TrackerAnswer v={v} /><Vessel v={v} /></div>
      </section>
      <div className="container">
        <section className="trs-stop">
          <h2>{t("tracker.s.stop")}</h2>
          <ul>{["a", "b", "c"].map((k) => <li key={k}><h3>{t(`tracker.s.stop.${k}`)}</h3><p>{t(`tracker.s.stop.${k}B`)}</p></li>)}</ul>
        </section>
        <section className="trs-more">
          <h2>{t("tracker.s.more")}</h2>
          {FOLDS.map((k) => (
            <details key={k} id={k} open={!!open[k]} onToggle={(e) => { const on = e.currentTarget.open; setOpen((o) => (!!o[k] === on ? o : { ...o, [k]: on })); }}>
              <summary>{t(`tracker.s.f.${k}`)}</summary>
              {open[k] && <div className="trs-fold"><p>{t(`tracker.s.f.${k}B`)}</p>{body[k]}</div>}
            </details>
          ))}
          <p className="trs-links">
            <Link to="/tracker/run">{t("tracker.s.run")}</Link><Link to="/tracker/api">{t("tracker.s.api")}</Link><Link to="/tracker/practice">{t("tracker.s.practice")}</Link>
          </p>
        </section>
      </div>
    </>
  );
}

/* ---------------- #inside: the tracker's box, digests and money, line by line ---------------- */

function Inside({ v }: { v: OurView }) {
  const t = useT();
  const ago = useAgo();
  const lang = t.lang;
  const em = v.emergency;
  const err = useErr();
  // the tracker's key is R4 of its box and the key of its address (checked on chain, 22 Nov 2026); the API does not send it
  const key = useMemo(() => { const r = parseKeyInput(OUR_TRACKER.address); return r.ok ? r.key : null; }, []);
  const nextIn = v.age !== null ? HEARTBEAT - v.age : null;
  const rows: [string, ReactNode, ReactNode?][] = [
    ["last", v.height !== null ? t("ui.tracker.block", { n: int(v.height) }) : DASH],
    ["next", v.height !== null ? t("tracker.m.nextAt", { h: int(v.height + HEARTBEAT) }) : DASH,
      <>{nextIn !== null && <>{nextIn >= 0 ? t("tracker.m.nextIn", { time: htime(nextIn, lang) }) : t("tracker.m.nextOver", { time: htime(-nextIn, lang) })} </>}{t("tracker.m.nextWhy")}</>],
    ["exit", em ? (em.open ? t("tracker.m.dialOpen", { h: int(em.opensAt) }) : t("tracker.m.dialAt", { h: int(em.opensAt) })) : DASH, <>{em && !em.open && <>{t("tracker.m.dialLeft", { time: htime(em.blocksLeft, lang) })} </>}{t("tracker.m.emergency")}</>],
    ["digest", v.digest ? <span className="trk-m-id"><code className="trk-code" title={v.digest}>{short(v.digest, 6, 4)}</code><CopyButton value={v.digest} small /></span> : DASH],
    ["live", v.inSync === null ? DASH : t(v.inSync ? "tracker.m.liveSame" : "tracker.m.liveAhead")],
    ...(v.pending ? [["pending", <ExtId key="p" kind="tx" id={v.pending.tx} />] as [string, ReactNode]] : []),
    ["fees", v.fees ? `${v.fees.partial ? "≥ " : ""}${ergStr(v.fees.nano)} ERG` : DASH, <>{t("tracker.m.feesSub")}{v.feesAt !== null ? ` ${t(v.feesCached ? "chain.ours.saved" : "chain.ours.answered", { ago: ago(v.feesAt) })}.` : ""}</>],
    ["f.nft", <ExtId key="n" kind="token" id={OUR_TRACKER.nft} />],
    ["f.box", v.box ? <ExtId kind="box" id={v.box} /> : DASH],
    ["f.address", <ExtId key="a" kind="address" id={OUR_TRACKER.address} />],
    ["card.key", key ? <span className="trk-m-id"><code className="trk-code" title={key}>{short(key, 6, 4)}</code><CopyButton value={key} small /></span> : DASH],
    ["f.mint", <a key="m" className="textlink" href={explorer.tx(OUR_TRACKER.mintTx)} target="_blank" rel="noreferrer">{t("ui.tracker.block", { n: int(OUR_TRACKER.mintHeight) })} <Icon name="ext" size={12} /></a>],
  ];
  return (
    <>
      {v.error && <p>{t("tracker.m.error", { why: err(v.error) })}</p>}
      {v.digest === EMPTY_DIGEST && <p>{t("tracker.m.emptyTree")}</p>}
      <dl className="trs-lines">
        {rows.map(([k, value, note]) => <div key={k}><dt>{t(`tracker.m.${k}`)}{note && <small>{note}</small>}</dt><dd>{value}</dd></div>)}
      </dl>
      <p><Link className="textlink" to={`/network/tracker/${OUR_TRACKER.nft}`}>{t("tracker.m.network")}</Link></p>
    </>
  );
}

/** Coverage = collateral / debt as the tracker reports it (2.0 = 200 %); "—" when there is no debt or no ratio. */
function Cover({ ratio }: { ratio: number | null }) {
  if (ratio === null) return <span className="dim">{DASH}</span>;
  return <span className={ratio < 1 ? "num trs-low" : "num"}>{ratioPct(ratio)}</span>;
}

/** A reserve owner: its seal and P2PK address (the tracker sends the key; the key is in the tooltip), and the quiet
 *  tag on ErgoScan's own test reserve. */
function Owner({ pk }: { pk: string }) {
  const addr = useMemo(() => { try { return p2pkAddress(pk); } catch { return null; } }, [pk]);
  return (
    <span className="trk-m-owner" title={pk}>
      <KeySeal pk={pk} size="sm" />
      {addr ? <ExtId kind="address" id={addr} /> : <code className="trk-code">{short(pk, 6, 4)}</code>}
      {isOurTestReserve(pk) && <OurTestReserveTag />}
    </span>
  );
}

function ExtId({ kind, id }: { kind: "token" | "box" | "address" | "tx"; id: string }) {
  const text = short(id, 6, 4);
  return (
    <span className="trk-m-id">
      <a className="trk-code" href={explorer[kind](id)} target="_blank" rel="noreferrer" title={id}>{text}</a>
      <Icon name="ext" size={12} />
      <CopyButton value={id} small />
    </span>
  );
}

/* ---------------- #reserves ---------------- */

export function Reserves({ v }: { v: OurView }) {
  const t = useT();
  const ago = useAgo();
  const phone = useIsPhone();
  const cols: Column<TrackedReserve>[] = [
    { key: "box", label: t("tracker.m.res.c.box"), lead: true, render: (r) => <ExtId kind="box" id={r.box} /> },
    { key: "o", label: t("tracker.m.res.c.owner"), render: (r) => <Owner pk={r.owner} /> },
    { key: "c", label: t("tracker.m.res.c.collateral"), align: "right", render: (r) => r.token
      ? <span className="num" title={t("tracker.m.res.tokenRaw", { id: short(r.token, 4, 4) })}>{units(r.collateral, 0, 0)} <span className="dim">{short(r.token, 4, 4)}</span></span>
      : <span className="num">{ergStr(r.collateral)} ERG</span> },
    // debt = the owner's note totals minus what is redeemed, in the reserve's own units (raw units for a token)
    { key: "d", label: t("tracker.m.res.c.debt"), align: "right", render: (r) => r.token
      ? <span className="num" title={t("tracker.m.res.tokenRaw", { id: short(r.token, 4, 4) })}>{units(r.debt, 0, 0)} <span className="dim">{short(r.token, 4, 4)}</span></span>
      : <span className="num">{sumOf(r.debt, 9)} ERG</span> },
    { key: "cov", label: t("tracker.m.res.c.cover"), render: (r) => <Cover ratio={r.ratio} /> },
    { key: "u", label: t("tracker.m.res.c.updated"), align: "right", render: (r) => (
      <span className="num">{int(r.updatedHeight)}{r.refundHeight > 0 && <span className="dim"> · {t("tracker.m.res.refund", { h: int(r.refundHeight) })}</span>}</span>
    ) },
  ];
  const when = v.reservesAt !== null ? t(v.reservesCached ? "chain.ours.saved" : "chain.ours.answered", { ago: ago(v.reservesAt) }) : null;
  return (
    <div className="trk-m-res">
      {v.reserves === null ? (
        <p className="t-small">{v.answeredAt === null && v.status !== "unreachable" ? t("tracker.m.key.loading") : DASH}</p>
      ) : v.reserves.length === 0 ? (
        <Empty title={t("tracker.m.res.emptyTitle")} text={t("tracker.m.res.emptyText")} ghost={t("tracker.m.res.ghost")} className="trk-m-empty" />
      ) : (
        <div className="trk-m-table"><Table<TrackedReserve> columns={cols} rows={v.reserves} rowKey={(r) => r.box} stack={phone} caption={t("tracker.s.f.reserves")} /></div>
      )}
      {when && <p className="t-small dim trk-m-when">{when}{v.reservesError ? ` · ${t("chain.ours.err." + v.reservesError.kind, { status: v.reservesError.status ?? DASH, message: v.reservesError.message })}` : ""}</p>}
      {v.skipped > 0 && <p className="t-small dim">{t.p("tracker.m.res.skipped", v.skipped)}</p>}
    </div>
  );
}

/* ---------------- #lookup ---------------- */

function KeyLookup({ ready }: { ready: boolean }) {
  const t = useT();
  const { lookup, run } = useKeyLookup();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [from, setFrom] = useState<string | null>(null);
  const [params] = useSearchParams();
  const asked = params.get("key");
  const nav = useLocation().key;
  const fromLink = useRef(false);
  const result = useRef<HTMLDivElement>(null);
  const [queued, setQueued] = useState<string | null>(null);
  // ?key= (a link to a lookup): fill the field now, ask once the page is ready; once per link click
  useEffect(() => {
    if (!asked) return;
    const r = parseKeyInput(asked);
    setText(asked);
    if (!r.ok) { setError(t(`tracker.m.key.err.${r.reason}`)); return; }
    setError(null);
    setFrom(r.from === "address" ? asked.trim() : null);
    setQueued(r.key);
  }, [asked, nav]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!queued || !ready) return;
    setQueued(null);
    fromLink.current = true;
    run(queued);
    document.getElementById("lookup")?.scrollIntoView({ block: "start" });
  }, [queued, ready, run]);
  // a lookup asked by a link: bring its answer into view once it is there (the page above may have grown meanwhile)
  useEffect(() => {
    if (lookup.phase !== "done" || !fromLink.current) return;
    fromLink.current = false;
    result.current?.scrollIntoView({ block: "nearest" });
  }, [lookup.phase]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const r = parseKeyInput(text);
    if (!r.ok) { setError(t(`tracker.m.key.err.${r.reason}`)); return; }
    setError(null);
    setFrom(r.from === "address" ? text.trim() : null);
    run(r.key);
  };
  return (
    <div className="trk-m-lookup">
      <form className="trk-m-form" onSubmit={submit} noValidate>
        <Field label={t("tracker.m.key.label")} help={t("tracker.m.key.help")} error={error ?? undefined}>
          <TextInput mono value={text} onChange={(s) => { setText(s); if (error) setError(null); }} placeholder={t("tracker.m.key.placeholder")} autoComplete="off" spellCheck={false} />
        </Field>
        <Key type="submit" variant="primary" icon="search" disabled={lookup.phase === "loading"}>{t("tracker.m.key.go")}</Key>
      </form>
      <div className="trk-m-result" aria-live="polite" ref={result}>
        {lookup.phase === "loading" && <p className="t-small">{t("tracker.m.key.loading")}</p>}
        {lookup.phase === "done" && (lookup.answer.ok
          ? <KeyResult data={lookup.answer.data} at={lookup.answer.at} from={from} />
          : <LookupFailed a={lookup.answer} />)}
      </div>
    </div>
  );
}

function LookupFailed({ a }: { a: Extract<ReturnType<typeof useKeyLookup>["lookup"], { phase: "done" }>["answer"] }) {
  const t = useT();
  if (a.ok) return null;
  const why = a.kind === "unavailable" ? t("chain.ours.err.unavailable", { status: a.status ?? DASH })
    : a.kind === "http" ? t("chain.ours.err.http", { message: a.message })
      : a.kind === "rate" && a.retryAfterMs ? `${t("chain.ours.err.rate")} · ${t("chain.ours.retry", { s: Math.ceil(a.retryAfterMs / 1000) })}`
        : t(`chain.ours.err.${a.kind}`);
  return <p className="trk-m-fail" role="alert">{t("tracker.m.key.failed", { why })}</p>;
}

export function KeyResult({ data, at, from }: { data: KeyStatus; at: number; from: string | null }) {
  const t = useT();
  const ago = useAgo();
  const phone = useIsPhone();
  const addr = useMemo(() => { try { return p2pkAddress(data.key); } catch { return null; } }, [data.key]);
  const empty = data.notes === 0 && data.denominations.every((d) => d.debt === 0n && d.collateral === 0n && d.notes === 0 && !d.reserve);
  const cols: Column<KeyDenomination>[] = [
    { key: "n", label: t("tracker.m.key.d.denom"), lead: true, render: (d) => <b>{d.symbol || short(d.id, 4, 4)}</b> },
    { key: "debt", label: t("tracker.m.key.d.debt"), align: "right", render: (d) => <span className="num">{sumOf(d.debt, d.decimals)}{d.symbol && ` ${d.symbol}`}</span> },
    { key: "col", label: t("tracker.m.key.d.collateral"), align: "right", render: (d) => <span className="num">{sumOf(d.collateral, d.decimals)}{d.symbol && ` ${d.symbol}`}</span> },
    { key: "cov", label: t("tracker.m.key.d.cover"), render: (d) => <Cover ratio={d.ratio} /> },
    { key: "notes", label: t("tracker.m.key.d.notes"), align: "right", render: (d) => <span className="num">{int(d.notes)}</span> },
    { key: "res", label: t("tracker.m.key.d.reserve"), render: (d) => d.reserve ? <ExtId kind="box" id={d.reserve} /> : <span className="dim">{DASH}</span> },
  ];
  return (
    <div className="trk-m-keyres">
      <div className="trk-m-keyhead">
        <KeySeal pk={data.key} size="md" />
        <div className="trk-m-keyt">
          <code className="trk-code">{short(data.key, 10, 8)}</code>
          <span className="t-small dim">
            {from ? t("tracker.m.key.fromAddr", { addr: short(from, 6, 4) }) : addr ? short(addr, 6, 4) : ""}
            {" · "}{t("chain.ours.answered", { ago: ago(at) })}
          </span>
        </div>
        <div className="trk-m-keytags">
          {isOurTestReserve(data.key) && <OurTestReserveTag />}
          <span className="label num">{t.p("tracker.m.key.notes", data.notes, { n: int(data.notes) })}</span>
          {data.pendingRefund && <span className="label">{t("tracker.m.key.refund")}</span>}
        </div>
      </div>
      {empty ? (
        <Empty title={t("tracker.m.key.noneTitle")} text={t("tracker.m.key.noneText")} ghost={short(data.key, 4, 4)} className="trk-m-empty" />
      ) : (
        <div className="trk-m-table"><Table<KeyDenomination> columns={cols} rows={data.denominations} rowKey={(d) => d.id} stack={phone} caption={t("tracker.m.key.d.denom")} /></div>
      )}
    </div>
  );
}
