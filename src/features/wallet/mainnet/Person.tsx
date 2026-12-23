// /wallet/mainnet/person#k=<key> — one person: what they have paid you, how much of it can be taken now and why not all
// of it, their reserve, and what you have paid them; following them (this browser only) and naming them. The key sits
// after #, so it reaches no server. The figures are the pair's own answer, checked over the signer's signature.
import { useMemo, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useT } from "@/app/lang";
import { Callout, CopyButton, Field, Icon, Key, KeySeal, Lamp, TextInput, int, short } from "@/ui";
import { fragmentOf, receiptIn, redeemLinkOf, unwatchIssuer, watchIssuer, watchedDenoms } from "@/mainnet/flows";
import { denomSymbol, p2pkAddress, type Denomination } from "@/mainnet/tx";
import { isPublicKeyHex } from "@/mainnet/vault";
import { useMw } from "./ctx";
import { R, net, useResource } from "./data";
import { ProblemText, TimeHint } from "./ui";
import { Gate } from "./gate";
import { Amt, UNKNOWN_DENOM, amtText } from "./denom";
import { HistRow } from "./Home";
import { readPair, takeOf, payerReserve, type PairRead } from "./people";
import { clockOf, leavingOf, usePayees, usePayers, type PayeeRow, type Payers } from "./People";

const STAGE_LAMP = { local: "signed", pending: "tracked", committed: "committed" } as const;

/** What this person owes you in one denomination. */
function PaysYou({ pk, denom, p, me, many }: { pk: string; denom: Denomination; p: Payers; me: string; many: boolean }) {
  const t = useT();
  const { height } = useMw();
  const row = p.rows.find((r) => r.pk === pk && r.denom === denom);
  // the pair itself, asked on this page whether or not the lists name it (the lists ask only the first payers)
  const pair = useResource(R.pair(pk, me, denom), { everyMs: 120_000 });
  const own = readPair(pair, pk, me, denom, net().clock.now());
  const x: PairRead = own.k === "reading" || (own.k === "failed" && row?.read.k === "note") ? row?.read ?? own : own;
  const v = x.k === "note" ? x.view : null;
  const all = useResource(R.allReserves(), { everyMs: 120_000, enabled: v !== null });
  const reserves = all.problem ? null : all.value;
  const reserve = payerReserve(reserves, pk, denom);
  const take = v ? takeOf(v, denom, reserve) : null;
  const leaving = v && v.outstanding > 0n ? leavingOf(reserve, height) : null;
  const w = p.watch.find((y) => y.pk === pk);
  const receipt = w ? receiptIn(w, denom) : null;
  if (x.k === "none" && !receipt && (many || !w)) return null;
  return (
    <section className={take && take.amount > 0n ? "pw-sum take" : "pw-sum take zero"}>
      <div className="pw-sum-h"><h2>{t("mw.pw.take.t")}{many ? ` · ${denomSymbol(denom)}` : ""}</h2>{v && <Lamp state={STAGE_LAMP[v.stage]} label={t(`mw.recv.stage.${v.stage}`)} />}</div>
      <div className="pw-big">{take ? <Amt raw={take.amount} denom={denom} /> : <span aria-hidden="true">—</span>}</div>
      {x.k === "reading" ? <p>{t("mw.pw.reading")}</p> : x.k === "none" ? <p>{t("mw.recv.noNote")}</p> : x.k === "bad" ? <p className="warn">{t("mw.recv.badAnswer")}</p>
        : x.k === "failed" ? <p className="warn">{t("mw.pw.row.failed")}. <ProblemText p={x.problem} what="read" /></p> : null}
      {v && take && (
        <>
          <dl className="pw-lines">
            <div><dt>{t("mw.recv.total")}</dt><dd><Amt raw={v.total} denom={denom} /></dd></div>
            <div><dt>{t("mw.recv.redeemed")}</dt><dd><Amt raw={v.redeemed} denom={denom} /></dd></div>
          </dl>
          {v.stage === "committed" && v.confirmedHeight !== null && <p>{t("mw.recv.committedAt", { h: int(v.confirmedHeight) })}</p>}
          {v.stage !== "committed" && <p>{t(`mw.recv.wait.${v.stage}`)} <TimeHint k="note" /></p>}
          {v.committed !== null && v.committed < v.total && <p>{t("mw.recv.partCommitted", { c: amtText(v.committed, denom) })}</p>}
          {x.k === "note" && x.staleAt !== null && <p className="warn">{t("mw.pw.stale", { at: clockOf(x.staleAt) })}</p>}
          {take.why === "gone" && <p className="warn">{t("mw.pw.who.gone")}</p>}
          {take.why === "small" && <p>{t("mw.pw.row.small")}</p>}
          {all.problem && v.redeemableNow > 0n && <p className="warn">{t("mw.pw.take.reserves")}</p>}
          {reserve && v.outstanding > 0n && <p className={take.why === "short" ? "warn" : undefined}>{t("mw.pw.who.holds", { amount: amtText(reserve.collateral, denom) })}</p>}
          {leaving && <Callout tone="alarm" title={leaving.open ? undefined : t("mw.pw.who.leavingT", { h: leaving.h, days: leaving.days })}>{t(leaving.open ? "mw.pw.who.leavingOpen" : "mw.pw.who.leavingB")}</Callout>}
          <p className="pw-help">{t("mw.recv.trackerFigures")}</p>
        </>
      )}
      {receipt && (!v || BigInt(receipt.total) > v.total) && <p>{t("mw.recv.receiptAhead", { total: amtText(BigInt(receipt.total), denom) })}</p>}
      {take && take.amount > 0n && <Key variant="metal" size="lg" block to={redeemLinkOf(pk, denom)}>{t("mw.pw.take.go", { amount: amtText(take.amount, denom) })}</Key>}
      <Key size="sm" variant="quiet" onClick={() => { void pair.refresh(); if (v) void all.refresh(); }} disabled={pair.loading}>{t("mw.pw.list.check")}</Key>
    </section>
  );
}

/** What you have paid this person in one denomination. */
function YouPaid({ r }: { r: PayeeRow }) {
  const t = useT();
  const d = r.denom === UNKNOWN_DENOM ? "erg" : r.denom;
  const total = r.view && r.view.total > r.total ? r.view.total : r.total;
  return (
    <section className="pw-sum">
      <h2>{t("mw.pw.who.paid")}</h2>
      <div className="pw-big"><Amt raw={total} denom={r.denom} /></div>
      {r.view === null ? <p className="warn">{t("mw.pw.who.paidUnread")}</p> : r.owed === 0n ? <p>{t("mw.pw.row.taken")}.</p>
        : r.view.redeemed > 0n ? <p>{t("mw.pw.who.paidTook", { amount: amtText(r.view.redeemed, d) })}</p> : <p>{t("mw.pw.who.paidNone")}</p>}
      <p className="pw-help">{t(`mw.note.st.${r.entry.state}`)}</p>
    </section>
  );
}

function PersonBody({ me, pk }: { me: string; pk: string }) {
  const t = useT();
  const { entries } = useMw();
  const p = usePayers(me);
  const payees = usePayees(me, p.watch, p.served, pk);
  const w = p.watch.find((x) => x.pk === pk) ?? null;
  const [name, setName] = useState(w?.name ?? "");
  const denoms = useMemo(() => {
    const s = new Set<Denomination>(["erg"]);
    for (const r of p.rows) if (r.pk === pk) s.add(r.denom);
    if (w) for (const d of watchedDenoms(w)) if (p.served.has(d) || receiptIn(w, d)) s.add(d);
    return [...s];
  }, [p.rows, w, pk, p.served]);
  const hist = entries.filter((e) => e.pub === me && (e.meta.to === pk || e.meta.issuer === pk));
  const address = p2pkAddress(pk);
  const pays = p.rows.some((r) => r.pk === pk);
  return (
    <div className="pw-person">
      <Link className="pw-back" to="/wallet/mainnet"><Icon name="left" size={16} />{t("mw.pw.who.back")}</Link>
      <header className="pw-who">
        <KeySeal pk={pk} size="md" />
        <div><h1>{w?.name ?? <span className="mono">{short(pk, 8, 6)}</span>}</h1><p className="mono">{short(address, 8, 6)}</p></div>
      </header>
      {denoms.map((d) => <PaysYou key={d} pk={pk} denom={d} p={p} me={me} many={denoms.length > 1} />)}
      {payees.map((r) => <YouPaid key={r.entry.id} r={r} />)}
      {/* not a payment request: Pay asks about this person's Basis wallet as for a key typed by hand */}
      <Key size="lg" block icon="pay" to={`/wallet/mainnet/pay#k=${pk}`}>{t("mw.p2.pay.person")}</Key>
      {(pays || w) && (
        <section>
          <h2>{w ? t("mw.pw.who.name") : t("mw.pw.who.follow")}</h2>
          <form className="mw-form" onSubmit={(e) => { e.preventDefault(); p.updateWatch((l) => watchIssuer(l, me, pk, { name: name.trim() || null, denoms: p.rows.filter((r) => r.pk === pk).map((r) => r.denom) })); }}>
            <Field label={t("mw.recv.nameL")} help={w ? t("mw.recv.nameHelp") : t("mw.pw.who.followB")}>
              <TextInput value={name} onChange={setName} maxLength={64} />
            </Field>
            <div className="mw-actions">
              <Key type="submit" disabled={!!w && (w.name ?? "") === name.trim()}>{w ? t("mw.pw.who.saveName") : t("mw.in.watch")}</Key>
              {w && <Key variant="quiet" onClick={() => p.updateWatch((l) => unwatchIssuer(l, pk))}>{t("mw.recv.unwatch")}</Key>}
            </div>
          </form>
        </section>
      )}
      <section>
        <h2>{t("mw.pw.who.hist")}</h2>
        {hist.length === 0 ? <p className="pw-help">{t("mw.pw.who.histNone")}</p> : <ul className="mw-hrows">{hist.slice(0, 10).map((e) => <HistRow key={e.id} e={e} />)}</ul>}
        <p className="pw-help"><Link className="pw-link" to="/wallet/mainnet/activity">{t("mw.home.histAll")}</Link></p>
      </section>
      <section>
        <h2>{t("mw.pw.who.address")}</h2>
        <p className="mono mw-break mw-addr">{address}</p>
        <div className="mw-actions"><CopyButton value={address} label={t("mw.fund.copy")} /><CopyButton className="quiet" value={pk} label={t("mw.recv.copyPk")} /></div>
      </section>
    </div>
  );
}

export function PersonScreen() {
  const t = useT();
  const { vault, state, me } = useMw();
  const loc = useLocation();
  const pk = (fragmentOf(loc.hash).k ?? "").toLowerCase();
  const ok = isPublicKeyHex(pk) && pk !== me?.pub;
  return (
    <Gate vault={vault} state={state}>
      {me && (ok ? <PersonBody key={pk} me={me.pub} pk={pk} /> : (
        <div className="pw-person">
          <Link className="pw-back" to="/wallet/mainnet"><Icon name="left" size={16} />{t("mw.pw.who.back")}</Link>
          <h1>{t("mw.pw.who.t")}</h1>
          <p className="pw-help">{t("mw.pw.who.none")}</p>
        </div>
      ))}
    </Gate>
  );
}
