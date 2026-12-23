// /wallet/mainnet/more — every screen of the wallet that is not one of the three in the bar, one line each, and the ways
// to the rest of the site (the phone's bar belongs to the wallet here).
import { Link } from "react-router-dom";
import { useT } from "@/app/lang";
import { Icon, Key, type IconName } from "@/ui";
import { useMw } from "./ctx";

type Item = [to: string, key: string, icon: IconName];
export const MORE: { key: string; items: Item[] }[] = [
  { key: "money", items: [
    ["/wallet/mainnet/reserve", "reserve", "coin"], ["/wallet/mainnet/topup", "topup", "plus"], ["/wallet/mainnet/refund", "refund", "clock"], ["/wallet/mainnet/redeem", "redeem", "redeem"],
    ["/wallet/mainnet/fund", "fund", "in"], ["/wallet/mainnet/withdraw", "withdraw", "arrow"],
  ] },
  { key: "key", items: [["/wallet/mainnet/activity", "activity", "table"], ["/wallet/mainnet/settings", "settings", "settings"]] },
  { key: "site", items: [["/wallet", "sandbox", "play"], ["/network", "network", "network"], ["/learn", "learn", "learn"]] },
];

export function MoreScreen() {
  const t = useT();
  const { vault, state } = useMw();
  return (
    <div className="pw-more">
      <h1>{t("mw.pw.more.h")}</h1>
      {MORE.map((g) => (
        <section key={g.key}>
          <h2>{t(`mw.pw.more.${g.key}`)}</h2>
          <ul className="pw-rows">
            {g.items.map(([to, k, icon]) => (
              <li key={to}>
                <Link className="pw-row" to={to}>
                  <span className="mw-hrow-dot" aria-hidden="true"><Icon name={icon} size={16} /></span>
                  <span className="pw-row-t"><b>{t(`mw.pw.more.${k}`)}</b><small>{t(`mw.pw.more.${k}B`)}</small></span>
                  <Icon name="right" size={16} />
                </Link>
              </li>
            ))}
          </ul>
          {g.key === "key" && state.status === "unlocked" && <Key icon="lock" onClick={() => vault.lock("manual")}>{t("mw.top.lock")}</Key>}
        </section>
      ))}
    </div>
  );
}
