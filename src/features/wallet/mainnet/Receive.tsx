// /wallet/mainnet/receive — the receiver's side (stage 1): the key's own payment link with its QR first, the amount and
// what for folded; then everyone who has paid this key, opened by itself once the key is unlocked (useInbox.ts), each a
// line that opens that person's page (Person.tsx: the figures, the redemption, following them). The rarer ways stay
// under «More ways»: ERG straight to the address, a receipt imported from a link (verified: the issuer's signature over
// the 80-byte note message), a payer added by key or address, the key itself, the project button (Tip.tsx).
// The link is the one the wallet always made (reqlink.ts): links and QR codes given out before open as they did. It may
// carry how to sign the receiver and what for (after #, plain text, unchecked), and names its denomination.
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { useLang, useT } from "@/app/lang";
import { AmountInput, Callout, Card, CopyButton, Field, Icon, Key, KeySeal, TextInput, short } from "@/ui";
import { TRACKER_NFT, WALLET_DENOMS, denomDecimals, denomSymbol } from "@/mainnet/tx";
import { WATCH_POLLED, decodeReceipt, fragmentOf, parseUnits, watchIssuer, watchedDenoms, type NoteReceipt } from "@/mainnet/flows";
import { parseKeyInput } from "@/chain/ours";
import { isPublicKeyHex } from "@/mainnet/vault";
import { QrCode } from "../lib/qr";
import { useMw } from "./ctx";
import { useWatchList } from "./data";
import { ProblemText, UnlockCard } from "./ui";
import { Gate } from "./gate";
import { DenomSwitch, FundTokensHint, amtText, useDenom, useOnDenomChange } from "./denom";
import { MEMO_MAX, NAME_MAX, labelledRequestLink } from "./reqlink";
import { ProjectButton } from "./Tip";
import { INBOX_VALID_S } from "./inbox";
import { PayerLine, clockOf, usePayers, type Payers } from "./People";

/** A receipt from a pasted link, a bare code or the page's own fragment. */
function receiptFrom(text: string): ReturnType<typeof decodeReceipt> | null {
  const s = text.trim();
  if (!s) return null;
  const hash = s.includes("#") ? s.slice(s.indexOf("#")) : null;
  const code = hash ? fragmentOf(hash).note ?? "" : s;
  return decodeReceipt(code, { trackerNft: TRACKER_NFT });
}

function ImportCard({ me, initial, bare }: { me: string; initial: string; bare?: boolean }) {
  const t = useT();
  const [text, setText] = useState(initial);
  const [list, update] = useWatchList(me);
  const [name, setName] = useState("");
  const r = receiptFrom(text);
  const mine = r && r.ok && r.receipt.recipient === me;
  const watched = r && r.ok ? list.some((w) => w.pk === r.receipt.issuer) : false;
  const add = (rc: NoteReceipt) => {
    update((l) => watchIssuer(l, me, rc.issuer, { name: name.trim() || null, receipt: rc }));
    setText("");
    setName("");
  };
  const body = (
      <div className="mw-form">
        <Field label={t("mw.recv.importL")} help={t("mw.recv.importHelp")}>
          <TextInput mono value={text} onChange={setText} placeholder={t("mw.recv.importPh")} autoComplete="off" />
        </Field>
        {r && !r.ok && <Callout tone="alarm">{t(`mw.recv.refuse.${r.reason}`)}</Callout>}
        {r && r.ok && !mine && <Callout tone="alarm">{t("mw.recv.refuse.other")}</Callout>}
        {r && r.ok && mine && (
          <div className="mw-form">
            <Callout tone="proof" title={t("mw.recv.validT")}>
              {t("mw.recv.validB", { total: amtText(r.receipt.total, r.receipt.denom ?? "erg"), at: new Date(Number(r.receipt.timestamp)).toISOString().slice(0, 16).replace("T", " ") + " UTC" })}
            </Callout>
            <div className="mw-filecard">
              <KeySeal pk={r.receipt.issuer} size="sm" />
              <div><div className="label">{t("mw.recv.issuer")}</div><div className="mono t-small mw-break">{r.receipt.issuer}</div></div>
            </div>
            <p className="t-small">{t("mw.recv.validNote")}</p>
            {!watched && (
              <Field label={t("mw.recv.nameL")} help={t("mw.recv.nameHelp")}>
                <TextInput value={name} onChange={setName} maxLength={64} />
              </Field>
            )}
            <Key variant="primary" onClick={() => add(r.receipt)}>{watched ? t("mw.recv.update") : t("mw.recv.watch")}</Key>
          </div>
        )}
      </div>
  );
  return bare ? body : <Card title={t("mw.recv.importT")} className="mw-recv-import">{body}</Card>;
}

/** No receipt link: watch a payer by public key or P2PK address. The pair route (issuer → this key) then shows the
 *  note, if there is one, exactly as for a watched issuer from a receipt; nothing is trusted that is not signed. */
function AddPayerCard({ me, bare }: { me: string; bare?: boolean }) {
  const t = useT();
  const { lang } = useLang();
  const [list, update] = useWatchList(me);
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const key = parseKeyInput(text, isPublicKeyHex);
  const self = key.ok && key.key === me;
  // already watched in every denomination; one watched from a receipt in one denomination gets the others added
  const old = key.ok ? list.find((w) => w.pk === key.key) ?? null : null;
  const have = !!old && WALLET_DENOMS.every((d) => watchedDenoms(old).includes(d));
  // a key off the curve has its own words here: it is read as a payer's key, not as a note's receiver (round 9)
  const err = text.trim() && !key.ok ? (key.reason === "point" ? t("mw.recv.addPoint") : t(`mw.pay.to.${key.reason}`)) : self ? t("mw.pay.to.self") : have ? t("mw.recv.addHave") : undefined;
  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!key.ok || self || have) return;
    update((l) => watchIssuer(l, me, key.key, { ...(old ? {} : { name: name.trim() || null }), denoms: WALLET_DENOMS }));
    setText("");
    setName("");
  };
  const body = (
      <form className="mw-form" onSubmit={add}>
        <Field label={t("mw.recv.addL")} help={t("mw.recv.addHelp", { syms: new Intl.ListFormat(lang === "ru" ? "ru" : "en").format(WALLET_DENOMS.map(denomSymbol)) })} error={err}>
          <TextInput mono value={text} onChange={setText} placeholder="9…" autoComplete="off" autoCapitalize="off" autoCorrect="off" />
        </Field>
        {key.ok && !self && !old && (
          <Field label={t("mw.recv.nameL")} help={t("mw.recv.nameHelp")}>
            <TextInput value={name} onChange={setName} maxLength={64} />
          </Field>
        )}
        <Key type="submit" disabled={!key.ok || self || have}>{t("mw.recv.addGo")}</Key>
      </form>
  );
  return bare ? body : <Card title={t("mw.recv.addT")}>{body}</Card>;
}

/** One folded way under «More ways»: its name and a hint, the card's own form inside. */
function Fold({ title, hint, children, open }: { title: string; hint: string; children: ReactNode; open?: boolean }) {
  return (
    <details className="mw-fold" open={open}>
      <summary><b>{title}</b><span className="t-small mw-dim">{hint}</span><Icon name="plus" size={16} className="mw-fold-i" /></summary>
      <div className="mw-fold-b">{children}</div>
    </details>
  );
}

/** Copy a link or Share it (only where the browser can share). */
function ShareButton({ url, title }: { url: string; title: string }) {
  const t = useT();
  if (typeof navigator === "undefined" || typeof navigator.share !== "function") return null;
  const go = async () => {
    try { await navigator.share({ title, url }); } catch { /* closed by the person, or refused: the copy button is next to it */ }
  };
  return <Key size="sm" icon="arrow" onClick={() => void go()}>{t("mw.recv.share")}</Key>;
}

/** «They pay you»: everyone who has paid this key, newest first, opened by itself once the key is unlocked (useInbox.ts);
 *  otherwise the payers followed here, said to be a part, and the way to the whole list. */
function Incoming({ p }: { p: Payers }) {
  const t = useT();
  const { vault, state } = useMw();
  const { inbox, rows, sum } = p;
  const s = inbox.state;
  return (
    <section className="pw-people" aria-labelledby="pw-in">
      <h2 id="pw-in">{t("mw.recv.mineT")}</h2>
      {rows.length > 0 && <ul className="pw-rows">{rows.map((r) => <PayerLine key={`${r.pk}|${r.denom}`} r={r} reserves={p.reserves} />)}</ul>}
      {s.k === "reading" && rows.length === 0 && <p className="pw-help">{t("mw.pw.reading")}</p>}
      {s.k === "list" && rows.length === 0 && s.list.refused === 0 && <p className="pw-help">{t("mw.pw.list.empty")}</p>}
      {s.k === "list" && s.list.refused > 0 && <p className="pw-help warn">{t("mw.in.refused", { n: s.list.refused })}</p>}
      {s.k === "list" && s.problem && <p className="pw-help warn">{t("mw.pw.stale", { at: clockOf(s.at) })}</p>}
      {s.k === "list" && !s.problem && sum.whole && rows.length > 0 && <p className="pw-help">{t("mw.pw.list.whole", { at: clockOf(s.at) })}</p>}
      {s.k !== "list" && s.k !== "reading" && rows.length > 0 && <p className="pw-help">{t("mw.pw.take.part")}</p>}
      {s.k === "closed" && <p className="pw-help">{t("mw.in.closed")}</p>}
      {s.k === "failed" && <p className="pw-help warn">{s.text ?? (s.problem ? <ProblemText p={s.problem} what="read" /> : t("mw.in.failed"))}</p>}
      {s.k === "ask" && rows.length === 0 && <p className="pw-help">{state.status === "unlocked" ? t("mw.in.lede") : t("mw.pw.take.locked")}</p>}
      {s.k === "unlock" && <UnlockCard vault={vault} state={state} why={t("mw.in.unlockWhy")} />}
      {(s.k === "ask" || s.k === "failed") && (
        <div className="mw-actions"><Key onClick={inbox.show} disabled={inbox.loading}>{s.k === "failed" ? t("mw.pw.again") : t("mw.in.show")}</Key></div>
      )}
      {s.k === "list" && (
        <div className="mw-actions">
          <Key size="sm" onClick={inbox.show} disabled={inbox.loading}>{t("mw.pw.list.check")}</Key>
          <Key size="sm" variant="quiet" onClick={inbox.forget}>{t("mw.in.forget")}</Key>
        </div>
      )}
      <details className="pw-small">
        <summary>{t("mw.pw.list.how")}</summary>
        <p>{t("mw.in.signNote", { h: INBOX_VALID_S / 3600 })}{inbox.until !== null && <> {t("mw.in.until", { at: clockOf(inbox.until * 1000) })}</>}</p>
        <p>{t("mw.recv.watchBudget", { n: WATCH_POLLED })}</p>
      </details>
    </section>
  );
}

export function ReceiveScreen() {
  const { vault, state, me } = useMw();
  return (
    // the whole screen waits for the key's backup: the request link, its QR, the key to share and the key's address
    // are not shown before it is checked (gate.tsx)
    <Gate vault={vault} state={state}>{me && <ReceiveBody me={me} />}</Gate>
  );
}

function ReceiveBody({ me }: { me: { pub: string; address: string } }) {
  const t = useT();
  const loc = useLocation();
  const { vault, state } = useMw();
  const payers = usePayers(me.pub);
  const [denom, setDenom] = useDenom();
  const [amountText, setAmountText] = useState("");
  const [nameText, setNameText] = useState("");
  const [memoText, setMemoText] = useState("");
  // an amount typed in one denomination is never kept under another (second review LOW-5)
  useOnDenomChange(denom, () => setAmountText(""));
  const amount = parseUnits(amountText, denomDecimals(denom));
  const initial = useMemo(() => (fragmentOf(loc.hash).note ? loc.hash : ""), [loc.hash]);
  const asked = amount !== null && amount > 0n ? amount : null;
  const link = labelledRequestLink(location.origin, { to: me.pub, amount: asked, nft: TRACKER_NFT, ...(denom === "erg" ? {} : { denom }) }, { name: nameText, memo: memoText });
  return (
    <div className="pw-recv">
      <div className="pw-get">
        <header className="pw-head">
          <h1>{t("mw.recv.h")}</h1>
          <p>{t("mw.pw.get.lead")}</p>
        </header>
        {initial && <ImportCard me={me.pub} initial={initial} key={initial} />}
        <div className="pw-qr">
          <div className="mw-qr"><QrCode text={link} size={232} label={t("mw.recv.askQr")} /></div>
          {asked !== null && <b>{amtText(asked, denom)}</b>}
          <p className="mono">{short(me.address, 6, 4)}</p>
        </div>
        <div className="pw-two">
          <CopyButton className="primary pw-copy" value={link} label={t("mw.recv.copyLink")} />
          <ShareButton url={link} title={t("mw.recv.shareTitle")} />
        </div>
        <Fold title={t("mw.pw.get.for")} hint={t("mw.pw.get.forHint")}>
          <div className="mw-form">
            <DenomSwitch note value={denom} onChange={(d) => { setDenom(d); setAmountText(""); }} />
            <Field label={denom === "erg" ? t("mw.recv.askAmount") : t("mw.dn.askAmount", { sym: denomSymbol(denom) })} help={t("mw.recv.askAmountHelp")}
              error={amountText && amount === null ? (denom === "erg" ? t("mw.amount.bad") : t("mw.dn.amountBad", { sym: denomSymbol(denom) })) : undefined}>
              <AmountInput value={amountText} onChange={setAmountText} unit={denomSymbol(denom)} />
            </Field>
            <Field label={t("mw.rq.memoL")}>
              <TextInput value={memoText} onChange={setMemoText} maxLength={MEMO_MAX} autoComplete="off" />
            </Field>
            <Field label={t("mw.rq.nameL")} help={t("mw.rq.labelsHelp")}>
              <TextInput value={nameText} onChange={setNameText} maxLength={NAME_MAX} autoComplete="off" />
            </Field>
          </div>
        </Fold>
        <p className="pw-say">{t("mw.pw.get.note")}</p>
      </div>
      <div className="pw-side">
        {state.status === "locked" ? <UnlockCard vault={vault} state={state} why={t("mw.p2.lock.b")} /> : <Incoming p={payers} />}
        <section>
          <h2>{t("mw.recv.moreT")}</h2>
          <Fold title={t("mw.pw.get.erg")} hint={t("mw.pw.get.ergHint")}>
            <div className="mw-form">
              <div className="pw-qr"><div className="mw-qr"><QrCode text={me.address} size={204} label={t("mw.recv.ergQr")} /></div></div>
              <div className="label">{t("mw.fund.addr")}</div>
              <div className="mono mw-break mw-addr">{me.address}</div>
              <div className="mw-actions">
                <CopyButton value={me.address} label={t("mw.fund.copy")} />
                <ShareButton url={me.address} title={t("mw.fund.addr")} />
                <Key size="sm" variant="quiet" icon="in" to="/wallet/mainnet/fund">{t("mw.recv.ergWatch")}</Key>
              </div>
              <p className="t-small">{t("mw.recv.ergB")}</p>
              <FundTokensHint />
            </div>
          </Fold>
          {!initial && <Fold title={t("mw.recv.importT")} hint={t("mw.recv.more.import")}><ImportCard me={me.pub} initial="" bare /></Fold>}
          <Fold title={t("mw.recv.addT")} hint={t("mw.recv.more.watch")}><AddPayerCard me={me.pub} bare /></Fold>
          <Fold title={t("mw.pw.get.key")} hint={t("mw.pw.get.keyHint")}>
            <div className="mw-form">
              <div className="mono mw-break mw-addr">{me.pub}</div>
              <div className="mw-actions"><CopyButton value={me.pub} label={t("mw.recv.copyPk")} /></div>
              <p className="t-small">{t("mw.pw.get.keyB")}</p>
            </div>
          </Fold>
          <Fold title={t("mw.tip.t")} hint={t("mw.recv.more.tip")}><ProjectButton me={me.pub} bare /></Fold>
          <Fold title={t("mw.recv.timesT")} hint={t("mw.pw.get.whenHint")}>
            <ul className="mw-facts">
              <li>{t("mw.time.note")}</li>
              <li>{t("mw.recv.times2")}</li>
              <li>{t("mw.time.redeem")}</li>
              <li>{t("mw.rq.askReceipt")}</li>
            </ul>
          </Fold>
        </section>
      </div>
    </div>
  );
}
