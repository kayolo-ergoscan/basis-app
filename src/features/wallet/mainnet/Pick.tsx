// Choosing a person (stage 2): the people this wallet knows, or a link, an address or a key, or a QR code read with the
// camera where the browser can read one. Whom Pay pays and from whom Redeem takes; it only fills in a key, every check
// stays with the screen that uses it.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useT } from "@/app/lang";
import { Field, Icon, Key, KeySeal, TextInput, short } from "@/ui";
import { p2pkAddress } from "@/mainnet/tx";
import { personLabel } from "./ui";

export interface Known { pk: string; name: string | null; sub?: ReactNode; value?: ReactNode }

/** People shown before «Show all». */
const FIRST = 4;

export const addressOf = (pk: string): string => { try { return p2pkAddress(pk); } catch { return ""; } };

export function KnownList({ people, onPick, label }: { people: readonly Known[]; onPick: (pk: string) => void; label: string }) {
  const t = useT();
  const [all, setAll] = useState(false);
  if (people.length === 0) return null;
  const shown = all ? people : people.slice(0, FIRST);
  return (
    <div>
      <ul className="pw-rows" aria-label={label}>
        {shown.map((x) => (
          <li key={x.pk}>
            <button type="button" className="pw-row" onClick={() => onPick(x.pk)}>
              <KeySeal pk={x.pk} size="sm" />
              <span className="pw-row-t"><b>{x.name ?? <span className="mono">{personLabel(x.pk)}</span>}</b>{x.sub && <small>{x.sub}</small>}</span>
              {x.value && <span className="pw-row-v">{x.value}</span>}
              <Icon name="right" size={16} />
            </button>
          </li>
        ))}
      </ul>
      {people.length > shown.length && <button type="button" className="textlink pw-pick-all" onClick={() => setAll(true)}>{t("mw.p2.pick.all", { n: people.length })}</button>}
    </div>
  );
}

/** The person chosen: the seal, the name and the whole address (what is checked against the receiver). */
export function Chosen({ pk, name, onChange, children }: { pk: string; name: string | null; onChange?: () => void; children?: ReactNode }) {
  const t = useT();
  return (
    <div className="pw-chosen">
      <KeySeal pk={pk} size="sm" />
      <div>
        <b>{name ?? <span className="mono">{personLabel(pk)}</span>}</b>
        <span className="mono mw-break">{addressOf(pk)}</span>
        {children}
      </div>
      {onChange && <Key size="sm" variant="quiet" onClick={onChange}>{t("mw.p2.pick.change")}</Key>}
    </div>
  );
}

export function KeyField({ text, onText, label, help, error, scan }: { text: string; onText: (s: string) => void; label: string; help: string; error?: string; scan?: boolean }) {
  return (
    <>
      <Field label={label} help={help} error={error}>
        <TextInput mono value={text} onChange={onText} autoComplete="off" />
      </Field>
      {scan && <Scan onText={onText} />}
    </>
  );
}

interface Detector { detect(src: CanvasImageSource): Promise<Array<{ rawValue: string }>> }
type DetectorCtor = new (o: { formats: string[] }) => Detector;

/** The camera, only while it is open; the picture never leaves the page. */
function Scan({ onText }: { onText: (s: string) => void }) {
  const t = useT();
  const [cam, setCam] = useState<"off" | "on" | "denied">("off");
  const video = useRef<HTMLVideoElement>(null);
  const got = useRef(onText);
  got.current = onText;
  const can = typeof window !== "undefined" && "BarcodeDetector" in window && !!navigator.mediaDevices;
  useEffect(() => {
    if (cam !== "on") return;
    let stream: MediaStream | null = null;
    let timer = 0;
    let stop = false;
    void (async () => {
      try {
        const det = new (window as unknown as { BarcodeDetector: DetectorCtor }).BarcodeDetector({ formats: ["qr_code"] });
        const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (stop || !video.current) { for (const x of s.getTracks()) x.stop(); return; }
        stream = s;
        video.current.srcObject = s;
        await video.current.play();
        const look = async () => {
          if (stop || !video.current) return;
          try {
            const text = (await det.detect(video.current))[0]?.rawValue;
            if (text && !stop) { got.current(text); setCam("off"); return; }
          } catch { /* the next frame */ }
          timer = window.setTimeout(() => void look(), 250);
        };
        void look();
      } catch { if (!stop) setCam("denied"); }
    })();
    return () => { stop = true; window.clearTimeout(timer); for (const x of stream?.getTracks() ?? []) x.stop(); };
  }, [cam]);
  if (!can) return <p className="pw-help">{t("mw.p2.pick.noScan")}</p>;
  return (
    <div className="pw-scan">
      {cam === "on" && <video ref={video} muted playsInline aria-label={t("mw.p2.pick.camAria")} />}
      <Key icon="scan" onClick={() => setCam(cam === "on" ? "off" : "on")}>{t(cam === "on" ? "mw.p2.pick.stop" : "mw.p2.pick.scan")}</Key>
      {cam === "denied" && <p className="pw-help warn">{t("mw.p2.pick.denied")}</p>}
    </div>
  );
}

/** What a step brought (the review, the result, a stop: `[data-shown]`) is brought into view from its beginning when its
 *  top is off the screen: on a phone the button that led to it sits far below the sums. */
export function useShown(step: string) {
  const ref = useRef<HTMLDivElement>(null);
  const was = useRef(step);
  useEffect(() => {
    if (was.current === step) return;
    was.current = step;
    const el = ref.current?.querySelector("[data-shown]");
    if (!el) return;
    const { top } = el.getBoundingClientRect();
    if (top < 70 || top > window.innerHeight * 0.6) el.scrollIntoView({ block: "start" });
  }, [step]);
  return ref;
}
