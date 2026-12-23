// Storage rent of a reserve box (round 9; advisory BA-01.2, wider: every reserve, ERG ones too). The figures come from
// the box itself (flows/rent.ts: its size, its creation height, its ERG); the words say what a charge would take, from
// which block, and that any move of the box (a top-up, a redemption, a refund start) starts the 4 years again. They
// lead with the ≈ 4 years, in a calm tone while those are far (round 9 review, item 3).
import { useLang, useT } from "@/app/lang";
import { Callout, int } from "@/ui";
import { STORAGE_FEE_FACTOR, boxRent, type BoxRent } from "@/mainnet/flows";
import { RESERVE_DEFAULT_CAP_NANOERG, denomSymbol, type Denomination, type ErgoBox } from "@/mainnet/tx";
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

/** The callout's tone: calm while the first charge is years away (every default reserve is below the fee, so a
 *  louder tone there would be on every card: round 9 review, item 3); within a year a policy note, or an alarm when the
 *  whole box is at stake; an alarm once a charge is due. */
export function rentTone(r: Pick<BoxRent, "whole" | "due">): "alarm" | "policy" | "calm" {
  if (r.due === "far") return "calm";
  if (r.due === "now" || r.whole) return "alarm";
  return "policy";
}

/** ERG the box lacks, rounded up to 0.01 ERG for the words ("0.59 ERG", not "0.583750001 ERG"). */
const SHORT_STEP = 10_000_000n;
export const shortRounded = (short: bigint): bigint => ((short + SHORT_STEP - 1n) / SHORT_STEP) * SHORT_STEP;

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
      <p>{t(r.due === "now" ? "mw.p3.rent.now" : "mw.p3.rent.short")}</p>
      <details className="pw-small">
        <summary>{t("mw.p3.rent.more")}</summary>
      <p>{r.whole ? t(token ? "mw.rent.wholeTok" : "mw.rent.whole", vars) : t("mw.rent.fee", vars)}</p>
      {r.due === "now" && <p><b>{t("mw.rent.now")}</b></p>}
      {r.whole && !token && (
        <p className="t-small">
          {t("mw.rent.cover", { short: ergText(shortRounded(r.short)), fee: vars.fee })}
          {/* above the usual cap only the «I understand» switch (Reserve, TopUp) lets that much in */}
          {box.value + r.short > RESERVE_DEFAULT_CAP_NANOERG && <> {t("mw.rent.coverCap", { cap: ergText(RESERVE_DEFAULT_CAP_NANOERG), switch: t("mw.res.bigT") })}</>}
        </p>
      )}
      <p className="t-small mw-dim">{t("mw.rent.clock")}</p>
      </details>
    </Callout>
  );
}

/** RentNote for a reserve box known by id (the tracker's entry names it): read once from /v1, nothing while loading. */
export function BoxRentById({ id, denom, when }: { id: string; denom: Denomination; /** "near": only a charge less than a year away; "far": only a later one */ when?: "near" | "far" }) {
  const { height } = useMw();
  const b = useResource(R.box(id));
  if (!b.value) return null;
  if (when && (boxRent(b.value.box, height).due === "far") !== (when === "far")) return null;
  return <RentNote box={b.value.box} denom={denom} tip={height} />;
}
