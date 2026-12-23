// /help — «how do I…» with a key to the very screen, and what can go wrong. Everything deeper is one link away.
import "./help.css";
import { useEffect, useRef } from "react";
import { Link, useLocation } from "react-router-dom";
import { useT } from "@/app/lang";
import { addTypeset } from "@/app/typeset";
import strings from "./strings";

addTypeset(strings);

const HOW: [string, string][] = [["get", "/wallet/mainnet/receive"], ["take", "/wallet/mainnet/redeem"], ["pay", "/wallet/mainnet/pay"], ["back", "/wallet/mainnet/reserve"], ["move", "/wallet/mainnet"]];
const RISKS = ["r1", "r2", "r3", "r4", "r5", "r6"];

export default function HelpPage() {
  const t = useT();
  const { hash } = useLocation();
  const ref = useRef<HTMLDivElement>(null);
  // a link to one answer (/help#r3) opens it
  useEffect(() => {
    const d = hash ? ref.current?.querySelector(`details${CSS.escape ? `#${CSS.escape(hash.slice(1))}` : hash}`) : null;
    if (d instanceof HTMLDetailsElement) d.open = true;
  }, [hash]);
  return (
    <div className="container calm" ref={ref}>
      <h1>{t("help.h")}</h1>
      <section>
        <h2>{t("help.how")}</h2>
        {HOW.map(([k, to]) => (
          <details key={k} id={k}><summary>{t(`help.${k}`)}</summary><p>{t(`help.${k}A`)}</p><p><Link className="calm-go" to={to}>{t(`help.${k}Go`)}</Link></p></details>
        ))}
      </section>
      <section id="risks">
        <h2>{t("help.risks")}</h2>
        {RISKS.map((k) => <details key={k} id={k}><summary>{t(`help.${k}`)}</summary><p>{t(`help.${k}A`)}</p></details>)}
      </section>
      <section>
        <h2>{t("help.moreH")}</h2>
        <p className="calm-links"><Link to="/learn/faq">{t("help.moreFaq")}</Link><a href="https://t.me/chaincashtalks" target="_blank" rel="noreferrer">{t("help.moreChat")}</a><Link to="/about">{t("help.moreAbout")}</Link></p>
      </section>
    </div>
  );
}
