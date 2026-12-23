// Small shared pieces of the tracker pages that do not need the town: inline marks, content texts.
import { Fragment, useCallback, type ReactNode } from "react";
import { useT } from "@/app/lang";
import { copy, pick, type Text } from "@/content";
import { humanTime, Tag } from "@/ui";

/** Inline marks for our strings and for content texts: `code`, **bold**, *serif italic*. */
export function md(s: string): ReactNode {
  const out: ReactNode[] = [];
  const re = /`([^`]+)`|\*\*(.+?)\*\*|\*(.+?)\*/g;
  let last = 0;
  let i = 0;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    if (m.index > last) out.push(s.slice(last, m.index));
    if (m[1] !== undefined) out.push(<code key={i++} className="trk-code">{m[1]}</code>);
    else if (m[2] !== undefined) out.push(<b key={i++}>{md(m[2])}</b>);
    else out.push(<em key={i++}>{md(m[3])}</em>);
    last = re.lastIndex;
  }
  if (last < s.length) out.push(s.slice(last));
  return out.length === 1 ? out[0] : <Fragment>{out}</Fragment>;
}

/** "≈ 14 min" that never breaks after the ≈. */
export const htime = (blocks: number, lang: "en" | "ru") => humanTime(blocks, lang).replace("≈ ", "≈\u00a0");

/** A content `Text` in the current language, with its inline code split out. */
export function useText() {
  const t = useT();
  return useCallback((x: Text) => md(pick(x, t.lang)), [t.lang]);
}

/** ErgoScan's tracker on mainnet: /about opens it, and so do /tracker and unknown /tracker addresses. */
export const TRACKER_HOME = "/tracker/mainnet";
/** The sandbox town's tracker T-01 (play money): a page of its own. */
export const TRACKER_PRACTICE = "/tracker/practice";

/** Where /tracker (or an unknown /tracker address) goes, with its query and hash. */
export function trackerHomeOf(search = "", hash = ""): string {
  return TRACKER_HOME + search + hash;
}

/** Head line of the sandbox's tracker pages: play money. */
export function HeadActions() {
  const t = useT();
  return (
    <div className="trk-head-actions">
      <span className="trk-sandbox-line">
        <Tag tone="agent" glyph="◌">{pick(copy.sandbox, t.lang)}</Tag>
        <span>{t("tracker.sandboxLine")}</span>
      </span>
    </div>
  );
}
