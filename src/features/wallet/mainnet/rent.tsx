// Storage rent of a reserve box (round 9; advisory BA-01.2, wider: every reserve, ERG ones too). The figures come from
// the box itself (flows/rent.ts: its size, its creation height, its ERG); the words say what a charge would take, from
// which block, and that any move of the box (a top-up, a redemption, a refund start) starts the 4 years again.
import { useLang, useT } from "@/app/lang";
import { Callout, int } from "@/ui";
import { STORAGE_FEE_FACTOR, boxRent, type BoxRent } from "@/mainnet/flows";
import { denomSymbol, type Denomination, type ErgoBox } from "@/mainnet/tx";
import { useMw } from "./ctx";
import { R, useResource } from "./data";
import { ergText } from "./ui";

/** Ergo's target: one block every 2 minutes. */
const BLOCK_MS = 120_000;

/** "Nov 2030": when a block that far ahead is expected, at 2 minutes a block (the words say «≈»). */
function whenText(lang: string, blocksLeft: number): string {
  const at = new Date(Date.now() + blocksLeft * BLOCK_MS);
  return new Intl.DateTimeFormat(lang === "ru" ? "ru" : "en", { year: "numeric", month: "short" }).format(at);
}

/** The callout's tone: an alarm when the whole box is at stake within a year (or now), or any charge is due now. */
export function rentTone(r: Pick<BoxRent, "whole" | "due">): "alarm" | "policy" | "calm" {
  if (r.due === "now" || (r.whole && r.due === "soon")) return "alarm";
  return r.whole ? "policy" : "calm";
}

/**
 * What storage rent means for this reserve box. `fresh`: the box a transaction under review would make (its clock
 * starts with it). Shown for every reserve: one whose ERG covers the fee only loses the fee each 4 years unmoved; one
 * whose ERG does not (every token reserve, any ERG reserve below ≈ 1.2 ERG) may be taken whole.
 */
export function RentNote({ box, denom, tip, fresh }: { box: Omit<ErgoBox, "boxId">; denom: Denomination; tip: number | null; fresh?: boolean }) {
  const t = useT();
  const { lang } = useLang();
  const r = boxRent(box, tip);
  const token = denom !== "erg";
  const factor = ergText(BigInt(STORAGE_FEE_FACTOR));
  const vars = { fee: ergText(r.fee), bytes: int(r.bytes), factor, h: int(r.eligibleAt), when: r.blocksLeft === null ? "—" : whenText(lang, r.blocksLeft), value: ergText(box.value), sym: denomSymbol(denom) };
  return (
    <Callout tone={rentTone(r)} title={fresh ? t("mw.rent.freshT") : t("mw.rent.T")}>
      <p>{r.whole ? t(token ? "mw.rent.wholeTok" : "mw.rent.whole", vars) : t("mw.rent.fee", vars)}</p>
      {r.due === "now" && <p><b>{t("mw.rent.now")}</b></p>}
      {r.whole && !token && <p className="t-small">{t("mw.rent.cover", { short: ergText(r.short), fee: vars.fee })}</p>}
      <p className="t-small mw-dim">{t("mw.rent.clock")}</p>
    </Callout>
  );
}

/** RentNote for a reserve box known by id (the tracker's entry names it): read once from /v1, nothing while loading. */
export function BoxRentById({ id, denom }: { id: string; denom: Denomination }) {
  const { height } = useMw();
  const b = useResource(R.box(id));
  if (!b.value) return null;
  return <RentNote box={b.value.box} denom={denom} tip={height} />;
}
