// The locked wallet (stage 2): people, sums and history are not shown until the passphrase is typed. The screen itself
// stays where it was, hidden: a review, a transaction being followed and a receipt are there again after the unlock.
// This hides the screen, not the storage: names and the journal lie in this browser unencrypted, as before.
import { useLocation } from "react-router-dom";
import { useT } from "@/app/lang";
import { useMw } from "./ctx";
import { openRequest } from "./reqlink";
import { RequestCard } from "./request";
import { UnlockCard } from "./ui";

/** Screens without people and sums of their own stay open: the key's own link (Receive hides its list itself), the menu,
 *  the settings and the key set-up. A key without its checked backup keeps its screens: they show the backup step. */
const OPEN = new Set(["setup", "settings", "more", "receive"]);
export function hiddenWhenLocked(pathname: string, status: string, backedUp: boolean): boolean {
  if (status !== "locked" || !backedUp) return false;
  return !OPEN.has(/^\/wallet\/mainnet\/([a-z]+)/.exec(pathname)?.[1] ?? "");
}

export function LockedScreen() {
  const t = useT();
  const { vault, state, entries, me } = useMw();
  const { pathname, hash } = useLocation();
  // a payment request came with the link itself: who asks is shown before the passphrase, as before
  const o = /\/pay\/?$/.test(pathname) ? openRequest(hash) : null;
  const mine = entries.filter((e) => e.pub === me?.pub);
  const going = mine.some((e) => e.kind !== "note" && e.sendAttempts > 0 && (e.state === "signed" || e.state === "sent" || e.state === "mempool" || e.state === "confirmed"));
  const unanswered = mine.some((e) => e.kind === "note" && e.state === "signed");
  return (
    <div className="pw-lockscreen">
      <h1>{t("mw.p2.lock.h")}</h1>
      {o && <RequestCard o={o} compact />}
      <UnlockCard vault={vault} state={state} why={t("mw.p2.lock.b")} />
      {unanswered && <p className="pw-help">{t("mw.p2.pay.openT")}.</p>}
      {going && <p className="pw-help">{t("mw.p2.lock.open")}</p>}
    </div>
  );
}
