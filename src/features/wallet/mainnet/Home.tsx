// /wallet/mainnet — the key's home, by people (stage 1): two sums («You can take», «You can pay»), the two actions, what is
// free at the address, then who pays this key and whom it pays, each a line that opens their page. The sums and their
// certainty come from people.ts: what was not read is said, never shown as 0, and a part is never shown as the whole.
// Until the key's backup is checked, a nudge leads to it first (the screens that would bring value to the key show the
// backup step anyway: gate.tsx). Every read is the wallet's own (data.ts): one start queue, nothing while the tab is
// hidden, 2 minutes between two reads of the same thing.
// Token reserves keep their own cards in their own unit; nothing is ever added across denominations.
import { useMemo, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useT } from "@/app/lang";
import { Callout, Card, HouseLights, Icon, Key, Tag, int, short } from "@/ui";
import { balanceOf, blocksToDays, redeemLinkOf, reserveLife, reserveTag, spendable, tokenBalanceOf } from "@/mainnet/flows";
import { blocksNewT1In, isOpenState, type JournalEntry } from "@/mainnet/vault";
import { RESERVE_TOKENS, denomOfToken, type ReserveToken } from "@/mainnet/tx";
import { useMw } from "./ctx";
import { R, inFlightOf, useResource, useUnspent } from "./data";
import { Erg, ProblemText, ReserveTag, UnlockCard, ergText } from "./ui";
import { Amt, amtText, denomQuery, entryDenom } from "./denom";
import { amountOf } from "./Activity";
import { owedElsewhere } from "./people";
import { PayeeLine, PayerLine, clockOf, takeFrom, useOwnMoney, usePayees, usePayers, type OwnMoney, type Payers } from "./People";

/** A token reserve of this key: its own figures in its own unit (the tracker's entry this key minted, as on Reserve). */
function TokenReserveCard({ token }: { token: ReserveToken }) {
  const t = useT();
  const { me, height, entries } = useMw();
  const denom = denomOfToken(token);
  const gate = useResource(me ? R.trackedGate(me.pub, denom) : null, { everyMs: 120_000 });
  const reserve = gate.value?.k === "own" ? gate.value.r : null;
  const t1 = me ? entries.find((e) => e.pub === me.pub && blocksNewT1In(e, denom)) ?? null : null;
  const life = reserve ? reserveLife(reserve.refundHeight, height) : null;
  const q = denomQuery(denom);
  return (
    <Card title={t("mw.home.q.oweIn", { sym: token.symbol })} aside={reserve ? <ReserveTag r={reserve} small /> : undefined}>
      {reserve ? (
        <>
          <div className="mw-figure big"><b><Amt raw={reserve.debt} denom={denom} /></b><span className="t-small mw-dim">{t("mw.home.oweB")}</span></div>
          <Backing collateral={amtText(reserve.collateral, denom)} r={reserve} />
          {life?.kind === "refund" && (
            <p className="t-small"><Tag tone={life.clock.open ? "ok" : "metal"} glyph="◷">{life.clock.open ? t("mw.ref.tagOpen") : t("mw.ref.tagWaiting")}</Tag> {life.clock.open ? t("mw.home.refundOpen") : t("mw.home.refundRun", { h: int(Number(life.clock.unlockAt)) })}</p>
          )}
          <div className="mw-actions">
            {life?.kind === "refund" ? (
              <Key size="sm" icon="coin" to={`/wallet/mainnet/refund${q}`}>{t("mw.home.refundSee")}</Key>
            ) : (
              <>
                <Key size="sm" icon="pay" to={`/wallet/mainnet/pay${q}`}>{t("mw.nav.pay")}</Key>
                <Key size="sm" icon="in" to={`/wallet/mainnet/topup${q}`}>{t("mw.res.topUp")}</Key>
              </>
            )}
            <Key size="sm" icon="coin" variant="quiet" to={`/wallet/mainnet/reserve${q}`}>{t("mw.home.reserveOpen")}</Key>
          </div>
        </>
      ) : t1 ? (
        <p className="t-small">{t("mw.home.t1Open", { state: t(`mw.state.${t1.state}`) })} <Key size="sm" to={`/wallet/mainnet/reserve${q}`}>{t("mw.home.reserveOpen")}</Key></p>
      ) : gate.value?.k === "unproven" ? (
        <p className="t-small">{t("mw.home.unproven")} <Key size="sm" to={`/wallet/mainnet/reserve${q}`}>{t("mw.home.reserveOpen")}</Key></p>
      ) : gate.value === null && !gate.problem ? (
        <p className="t-small mw-dim">{t("mw.top.loading")}</p>
      ) : gate.value === null && gate.problem ? (
        <p className="t-small"><ProblemText p={gate.problem} what="read" /></p>
      ) : (
        <p className="t-small mw-dim">{t("mw.home.unchecked")}</p>
      )}
    </Card>
  );
}

/** Under a token card's figure: the reserve behind those notes, and how much of them it covers, in words. */
function Backing({ collateral, r }: { collateral: string; r: { collateral: bigint; debt: bigint; pendingRedemption: bigint } }) {
  const t = useT();
  const tag = reserveTag(r);
  return (
    <p className="t-small mw-backing">
      {t("mw.home.backedBy", { reserve: collateral })}
      {/* floor, not round: 149.6 % must not read «150 %» next to a «watch» band */}
      {tag.kind === "band" ? ` ${t("mw.home.cover", { pct: int(Math.floor(tag.pct)) })}` : ""}
    </p>
  );
}

/** One line of the history: a mark, what it was, its state and date, and the amount. */
function HRow({ mark, title, sub, value }: { mark: ReactNode; title: ReactNode; sub: ReactNode; value: ReactNode }) {
  return (
    <li className="mw-hrow-li">
      <div className="mw-hrow">
        <span className="mw-hrow-m" aria-hidden="true">{mark}</span>
        <span className="mw-hrow-w"><b>{title}</b><span>{sub}</span></span>
        <span className="mw-hrow-v">{value}</span>
      </div>
    </li>
  );
}
const Dot = ({ icon }: { icon: string }) => <span className="mw-hrow-dot"><Icon name={icon} size={15} /></span>;

/** A journal entry as one row: what it was, its state and date, its amount in its own denomination. */
const KIND_ICON: Record<string, string> = { note: "pay", redeem: "redeem", withdraw: "right", t1: "coin", topup: "in", "refund-start": "clock", "refund-end": "coin", combine: "loop" };
export function HistRow({ e }: { e: JournalEntry }) {
  const t = useT();
  const kind = e.meta.combine === true ? "combine" : e.kind;
  const to = typeof e.meta.to === "string" ? e.meta.to : "";
  const title = e.kind === "note" && to ? t("mw.home.noteTo", { who: short(to, 6, 4) }) : t(`mw.kind.${kind}`);
  const state = e.kind === "note" ? t(`mw.note.st.${e.state}`) : t(`mw.state.${e.state}`);
  const at = new Date(e.createdAt).toISOString().slice(0, 16).replace("T", " ");
  return (
    <HRow mark={<Dot icon={KIND_ICON[kind] ?? "note"} />} title={title} sub={`${state} · ${at}`}
      value={<Amt raw={amountOf(e)} denom={entryDenom(e)} sign={e.kind === "redeem" ? "favour" : "none"} tone={e.kind === "redeem" ? "up" : undefined} />} />
  );
}

/** A figure that is not here: a dash, never a zero. */
const Big = ({ children }: { children?: ReactNode }) => <div className="pw-big">{children ?? <span aria-hidden="true">—</span>}</div>;

/** «You can take»: the sum of what can be redeemed now, and everything that makes it less than sure. */
export function TakeCard({ p }: { p: Payers }) {
  const t = useT();
  const { vault, state } = useMw();
  const { sum, rows, reserves, inbox } = p;
  const s = inbox.state;
  const reading = s.k === "reading" || (sum.reading > 0 && sum.value === null);
  // where the key leads: the payer with the most to take, ERG first (each redemption is one payer's)
  const can = rows.map((r) => ({ r, amount: takeFrom(r, reserves).take?.amount ?? 0n })).filter((x) => x.amount > 0n)
    .sort((a, b) => (a.r.denom === "erg" ? 0 : 1) - (b.r.denom === "erg" ? 0 : 1) || (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0));
  const first = can[0];
  const showAll = s.k === "ask" || s.k === "failed";
  const failed = s.k === "failed";
  return (
    <section className={sum.value ? "pw-sum take" : "pw-sum take zero"} aria-labelledby="pw-take">
      <h2 id="pw-take">{t("mw.pw.take.t")}</h2>
      <Big>{sum.value !== null && !(s.k === "reading" && rows.length === 0) ? <Erg nano={sum.value} /> : undefined}</Big>
      {reading ? <p>{t("mw.pw.reading")}</p>
        : sum.value === null ? <p className={failed || sum.unread > 0 ? "warn" : undefined}>{failed || sum.unread > 0 ? t("mw.pw.take.failed") : s.k === "closed" ? t("mw.in.closed") : t("mw.pw.take.locked")}</p>
          : sum.value > 0n ? <p>{t("mw.pw.take.promise")}</p>
            : sum.whole && rows.length === 0 ? <p>{t("mw.pw.take.zero")}</p> : <p>{t("mw.pw.take.done")}</p>}
      {sum.waiting > 0n && <p>{t("mw.pw.take.wait", { amount: ergText(sum.waiting) })}</p>}
      {p.checking && <p>{t("mw.pw.take.checking")}</p>}
      {sum.value !== null && sum.reading > 0 && <p>{t("mw.pw.take.reading", { n: sum.reading })}</p>}
      {sum.value !== null && sum.unread > 0 && <p className="warn">{t("mw.pw.take.unread", { n: sum.unread })}</p>}
      {sum.value !== null && !sum.whole && !reading && s.k !== "list" && <p>{t("mw.pw.take.part")}</p>}
      {s.k === "list" && s.list.refused > 0 && <p className="warn">{t("mw.pw.take.refused", { n: s.list.refused })}</p>}
      {sum.staleAt !== null && <p className="warn">{t("mw.pw.stale", { at: clockOf(sum.staleAt) })}</p>}
      {sum.reservesUnread && !p.checking && <p className="warn">{t("mw.pw.take.reserves")}</p>}
      {failed && s.k === "failed" && (s.text || s.problem) && <p>{s.text ?? <ProblemText p={s.problem!} what="read" />}</p>}
      {first && (
        <Key variant="metal" size="lg" block to={redeemLinkOf(first.r.pk, first.r.denom)}>
          {can.length === 1 ? t("mw.pw.take.go", { amount: amtText(first.amount, first.r.denom) })
            : t("mw.pw.take.goWho", { who: first.r.name ?? short(first.r.pk, 6, 4), amount: amtText(first.amount, first.r.denom) })}
        </Key>
      )}
      {showAll && <Key block onClick={inbox.show} disabled={inbox.loading}>{failed ? t("mw.pw.again") : state.status === "unlocked" || sum.value !== null ? t("mw.pw.take.show") : t("mw.pw.take.pass")}</Key>}
      {s.k === "unlock" && <UnlockCard vault={vault} state={state} why={t("mw.in.unlockWhy")} />}
    </section>
  );
}

/** «You can pay»: the key's own reserve less what is promised from it, or why there is no such sum. */
function PayCard({ own }: { own: OwnMoney }) {
  const t = useT();
  const { pay } = own;
  const { height } = useMw();
  const to = "/wallet/mainnet/reserve";
  const go = (label: string, href = to) => <Link className="pw-link" to={href}>{label}</Link>;
  let big: ReactNode;
  let body: ReactNode;
  switch (pay.k) {
    case "amount":
      big = <Erg nano={pay.value} />;
      body = (
        <>
          <p>{go(t("mw.pw.pay.of", { reserve: ergText(pay.collateral), debt: ergText(pay.debt) }))}</p>
          {pay.value === 0n && <p>{t("mw.pw.pay.over")} {go(t("mw.pw.more.topup"), "/wallet/mainnet/topup")}</p>}
        </>
      );
      break;
    case "refund":
      big = <Erg nano={0n} />;
      body = (
        <>
          <p>{pay.open ? t("mw.pw.pay.refundOpen") : t("mw.pw.pay.refund", { h: int(pay.unlockAt), days: height === null ? "—" : blocksToDays(pay.unlockAt - height - 1) })}</p>
          <p>{go(t("mw.pw.pay.refundOf", { reserve: ergText(pay.collateral), debt: ergText(pay.debt) }), "/wallet/mainnet/refund")}</p>
        </>
      );
      break;
    case "none": big = <Erg nano={0n} />; body = <p>{t("mw.pw.pay.none")} {go(t("mw.pw.pay.noneGo"))}</p>; break;
    case "creating": body = <p>{t("mw.pw.pay.creating", { state: t(`mw.state.${pay.state}`).toLowerCase() })} {go(t("mw.pw.open"))}</p>; break;
    case "several": body = <p className="warn">{t("mw.pw.pay.several", { n: pay.n })} {go(t("mw.pw.open"))}</p>; break;
    case "unproven": body = <p className="warn">{t("mw.home.unproven")} {go(t("mw.pw.open"))}</p>; break;
    case "unchecked": body = <p className="warn">{t("mw.home.unchecked")} {go(t("mw.pw.open"))}</p>; break;
    case "reading": body = <p>{t("mw.pw.reading")}</p>; break;
    case "failed": body = <><p className="warn">{t("mw.pw.pay.failed")}</p><p><ProblemText p={pay.problem} what="read" /></p><Key block onClick={() => void own.gate.refresh()} disabled={own.gate.loading}>{t("mw.pw.again")}</Key></>;
  }
  return (
    <section className="pw-sum pay" aria-labelledby="pw-pay">
      <h2 id="pw-pay">{t("mw.pw.pay.t")}</h2>
      <Big>{big}</Big>
      {body}
      {(pay.k === "amount" || pay.k === "refund") && pay.staleAt !== null && <p className="warn">{t("mw.pw.stale", { at: clockOf(pay.staleAt) })}</p>}
    </section>
  );
}

/** What is free at the key's own address, its tokens, and the two ways in and out. */
function FreeRow() {
  const t = useT();
  const { me, height, entries } = useMw();
  const un = useUnspent(me, height);
  const usable = useMemo(() => (me && un.value ? spendable(un.value.boxes, inFlightOf(entries, me.pub)) : []), [me, un.value, entries]);
  const nano = un.value ? balanceOf(un.value.boxes, usable).nano : null;
  const tokens = RESERVE_TOKENS.map((tk) => ({ tk, raw: tokenBalanceOf(usable, tk.id) })).filter((x) => x.raw > 0n);
  return (
    <section className="pw-free" aria-label={t("mw.pw.free")}>
      <div className="pw-free-l"><span>{t("mw.pw.free")}</span><b>{nano !== null ? <Erg nano={nano} /> : "—"}</b></div>
      {un.problem && <p className="warn">{un.value && un.at !== null ? t("mw.pw.stale", { at: clockOf(un.at) }) : t("mw.pw.free.failed")}</p>}
      {un.value && !un.value.complete && <p>{t("mw.pw.free.part")}</p>}
      {tokens.map(({ tk, raw }) => (
        <div className="pw-free-l" key={tk.id}><Link className="pw-link" to={`/wallet/mainnet/withdraw${denomQuery(denomOfToken(tk))}`}>{t("mw.dn.send")}: {tk.symbol}</Link><b><Amt raw={raw} denom={denomOfToken(tk)} /></b></div>
      ))}
      <p><Link className="pw-link" to="/wallet/mainnet/fund">{t("mw.home.fund")}</Link><Link className="pw-link" to="/wallet/mainnet/withdraw">{t("mw.home.withdraw")}</Link></p>
    </section>
  );
}

/** The setup as one thin strip until every window is lit. */
function SetupStrip({ own }: { own: OwnMoney }) {
  const t = useT();
  const { me, state, height, entries } = useMw();
  const un = useUnspent(me, height);
  const mine = entries.filter((e) => e.pub === me?.pub);
  const notes = mine.some((e) => e.kind === "note" && e.state !== "failed" && e.state !== "abandoned" && entryDenom(e) === "erg");
  const has = own.pay.k === "amount" || own.pay.k === "refund";
  const t1 = mine.some((e) => blocksNewT1In(e, "erg"));
  const funded = has || t1 || (un.value !== null && un.value.boxes.some((b) => b.box.value > 0n));
  const quest = [true, state.backedUp, funded, has, notes];
  const lit = quest.filter(Boolean).length;
  const known = un.value !== null && own.pay.k !== "reading";
  if (!state.backedUp || !known || lit === quest.length) return null;
  const step = !funded ? "fund" : own.pay.k === "none" ? "reserve" : !notes && own.pay.k === "amount" ? "note" : null;
  if (!step) return null;
  return (
    <div className="mw-strip">
      <HouseLights steps={quest} now={quest.findIndex((x) => !x)} size={34} />
      <span>{t("mw.home.strip", { n: lit, total: quest.length })}</span>
      <Key size="sm" variant="quiet" className="mw-strip-go" to={`/wallet/mainnet/${step === "note" ? "pay" : step}`}>{t(`mw.home.next.${step}`)} →</Key>
    </div>
  );
}

export function HomeScreen() {
  const t = useT();
  const { state, me, entries } = useMw();
  const pub = me!.pub;
  const payers = usePayers(pub);
  const own = useOwnMoney(pub);
  const payees = usePayees(pub, payers.watch, payers.served);
  const mine = useMemo(() => entries.filter((e) => e.pub === pub), [entries, pub]);
  const open = mine.filter((e) => isOpenState(e.state));
  const elsewhere = owedElsewhere(own.pay, own.pending, payees.filter((r) => r.denom === "erg").map((r) => r.owed));
  const tokenCards = RESERVE_TOKENS.filter((tk) => (own.listed ?? []).some((r) => r.owner === pub && r.token === tk.id) || mine.some((e) => blocksNewT1In(e, denomOfToken(tk))));
  const nobody = payers.rows.length === 0 && payees.length === 0;
  // while the reserve is being read the keys keep their usual look: they do not swap for a key that can pay
  const canPay = own.pay.k === "reading" || (own.pay.k === "amount" && own.pay.value > 0n);
  return (
    <div className="pw-home">
      <h1 className="sr-only">{t("mw.nav.home")}</h1>
      <div className="pw-money">
        {!state.backedUp ? (
          <Callout tone="metal" icon="warn" className="mw-nudge" title={t("mw.home.nudgeT")}>
            <p>{t("mw.home.nudgeB")}</p>
            <Key variant="primary" to="/wallet/mainnet/setup">{t("mw.gate.backupGo")}</Key>
          </Callout>
        ) : <TakeCard p={payers} />}
        <PayCard own={own} />
        <nav className="pw-two" aria-label={t("mw.home.actsAria")}>
          <Key variant={canPay ? "primary" : "default"} size="lg" icon="pay" to="/wallet/mainnet/pay">{t("mw.nav.pay")}</Key>
          <Key variant={canPay ? "default" : "primary"} size="lg" icon="request" to="/wallet/mainnet/receive">{t("mw.nav.receive")}</Key>
        </nav>
        <FreeRow />
      </div>
      <div className="pw-people">
        <SetupStrip own={own} />
        {nobody && <section className="pw-none"><h2>{t("mw.pw.people.none.t")}</h2><p>{t("mw.pw.people.none.b")}</p></section>}
        {payers.rows.length > 0 && (
          <section>
            <h2>{t("mw.pw.in")}</h2>
            <ul className="pw-rows">{payers.rows.map((r) => <PayerLine key={`${r.pk}|${r.denom}`} r={r} reserves={payers.reserves} />)}</ul>
            {!payers.sum.whole && payers.inbox.state.k !== "reading" && <p className="pw-help">{t("mw.pw.list.part")}</p>}
          </section>
        )}
        {payees.length > 0 && (
          <section>
            <h2>{t("mw.pw.out")}</h2>
            <ul className="pw-rows">{payees.map((r) => <PayeeLine key={r.entry.id} r={r} />)}</ul>
          </section>
        )}
        {elsewhere !== null && elsewhere > 0n && <p className="pw-help">{t("mw.pw.else", { amount: ergText(elsewhere) })}</p>}
        {tokenCards.length > 0 && <div className="mw-answers">{tokenCards.map((tk) => <TokenReserveCard key={tk.id} token={tk} />)}</div>}
        {mine.length > 0 && (
          <section>
            <h2>{t("mw.home.histT")}</h2>
            <ul className="mw-hrows">{mine.slice(0, 3).map((e) => <HistRow key={e.id} e={e} />)}</ul>
            <p className="pw-help"><Link className="pw-link" to="/wallet/mainnet/activity">{t("mw.home.histAll")}</Link>{open.length > 3 && <> {t("mw.home.histOpen", { n: open.length })}</>}</p>
          </section>
        )}
        <section className="pw-beta">
          <h2>{t("mw.beta.t")}</h2>
          <p>{t("mw.warn.small")} {t("mw.warn.key")} {t("mw.warn.experimentalHome")}</p>
        </section>
      </div>
    </div>
  );
}
