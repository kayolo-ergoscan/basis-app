// /about — the one list. Each line opens a page that was in the menu before; nothing was removed.
import "@/features/help/help.css";
import { Link } from "react-router-dom";
import { openCommandBar } from "@/app/commands";
import { useT } from "@/app/lang";
import { addTypeset } from "@/app/typeset";
import { REPOS } from "@/content/repos";
import { Icon } from "@/ui";
import strings from "./strings";

addTypeset(strings);

export const LIST: { h: string; items: [key: string, to: string][] }[] = [
  { h: "look", items: [["play", "/play"], ["tracker", "/tracker/mainnet"], ["network", "/network"]] },
  { h: "read", items: [["learn", "/learn"], ["faq", "/learn/faq"], ["story", "/story"]] },
  { h: "dev", items: [["devs", "/learn/developers"], ["api", "/tracker/api"], ["circle", "/learn/circle"]] },
];

export default function AboutPage() {
  const t = useT();
  return (
    <div className="container calm">
      <h1>{t("about.h")}</h1>
      <p>{t("about.lead")}</p>
      {LIST.map((g) => (
        <section key={g.h}>
          <h2>{t(`about.${g.h}`)}</h2>
          <div className="calm-list">
            {g.items.map(([k, to]) => <Link key={k} to={to}><span><b>{t(`about.${k}`)}</b><small>{t(`about.${k}B`)}</small></span><Icon name="right" size={16} /></Link>)}
            {g.h === "read" && <button type="button" onClick={() => openCommandBar()}><span><b>{t("about.search")}</b><small>{t("about.searchB")}</small></span><Icon name="search" size={16} /></button>}
          </div>
          {g.h === "dev" && (
            <p className="calm-links">
              <a href={REPOS.app.url} target="_blank" rel="noreferrer">{t("about.app")}</a>
              <a href={REPOS.tracker.url} target="_blank" rel="noreferrer">{t("about.trackerCode")}</a>
              <a href={REPOS.reference.url} target="_blank" rel="noreferrer">{t("about.ref")}</a>
            </p>
          )}
        </section>
      ))}
    </div>
  );
}
