// / — one question: is this for me? What it is in one sentence, a try by hand, two ways straight into the real wallet by
// what the reader came for, how the money moves, and when an ordinary transfer is better. How it is built: /about.
import "@/ui/night-scene.css";
import "./front.css";
import { useState } from "react";
import { Link, Navigate, useLocation } from "react-router-dom";
import { useT } from "@/app/lang";
import { addTypeset } from "@/app/typeset";
import { Icon, Key, NightScene, money } from "@/ui";
import strings from "./strings";

addTypeset(strings);

const ONE = 0.02, FEE = 0.001;
/** Sections of the former front page, now at /story: links to them («/#mainnet») keep opening them. */
const MOVED = ["#how", "#doors", "#mainnet", "#faq"];
const never = () => false;

/** The idea by hand: every press is a payment, the chain sees one transaction at the end. No key, no network. */
function Try() {
  const t = useT();
  const [n, setN] = useState(3);
  const [taken, setTaken] = useState(false);
  const all = ONE * n;
  return (
    <section className="fr-try" aria-label={t("front.try.aria")}>
      <p className="fr-tag">{t("front.try.tag")}</p>
      <div className="fr-two" aria-hidden="true">
        <span>{t("front.try.you").slice(0, 1)}</span>
        <i>{!taken && <b key={n} />}</i>
        <span className="alt">{t("front.try.cafe").slice(0, 1)}</span>
      </div>
      <div className="fr-names"><span>{t("front.try.you")}</span><span>{t("front.try.cafe")}</span></div>
      <p className="fr-sum" aria-live="polite"><b className="num">{money(taken ? all - FEE : all, taken ? 3 : 2)}</b> ERG</p>
      <p className="fr-sub">{taken ? t("front.try.took", { fee: money(FEE, 3) }) : t("front.try.can")}</p>
      <dl>
        <div><dt>{t("front.try.pays")}</dt><dd>{n}</dd></div>
        <div><dt>{t("front.try.fees")}</dt><dd>0 ERG</dd></div>
        <div><dt>{t("front.try.txs")}</dt><dd>{taken ? 1 : 0}</dd></div>
      </dl>
      <div className="fr-keys">
        {taken
          ? <Key block onClick={() => { setN(1); setTaken(false); }}>{t("front.try.again")}</Key>
          : <><Key onClick={() => setN(Math.min(n + 1, 40))}>{t("front.try.pay", { one: money(ONE) })}</Key><Key variant="quiet" onClick={() => setTaken(true)}>{t("front.try.take")}</Key></>}
      </div>
    </section>
  );
}

export default function FrontPage() {
  const t = useT();
  const { hash } = useLocation();
  if (MOVED.includes(hash)) return <Navigate to={`/story${hash}`} replace />;
  return (
    <div className="fr">
      <section className="fr-hero">
        <div className="fr-town" aria-hidden="true"><NightScene towerFilter={never} /></div>
        <div className="container fr-hero-in">
          <div>
            <h1><span>{t("front.h1")}</span> <span>{t("front.h2")}</span></h1>
            <p className="fr-lead">{t("front.lead")}</p>
            <div className="fr-doors">
              <Key variant="primary" size="lg" to="/wallet/mainnet/pay">{t("front.pay")}</Key>
              <Key size="lg" to="/wallet/mainnet/receive">{t("front.get")}</Key>
            </div>
            <p className="fr-beta"><Icon name="warn" size={16} /><span>{t("front.beta")} <Link to="/help#risks">{t("front.betaMore")}</Link></span></p>
          </div>
          <Try />
        </div>
      </section>
      <section className="container fr-how">
        <h2>{t("front.how")}</h2>
        <ol>
          {["s1", "s2", "s3"].map((k) => <li key={k}><h3>{t(`front.${k}`)}</h3><p>{t(`front.${k}b`)}</p><small>{t(`front.${k}c`)}</small></li>)}
        </ol>
      </section>
      <section className="container fr-fit">
        <div><h2>{t("front.fit")}</h2><ul><li>{t("front.fit1")}</li><li>{t("front.fit2")}</li></ul></div>
        <div><h2>{t("front.not")}</h2><ul><li>{t("front.not1")}</li><li>{t("front.not2")}</li></ul></div>
      </section>
    </div>
  );
}
