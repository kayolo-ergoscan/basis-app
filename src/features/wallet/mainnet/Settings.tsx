// /wallet/mainnet/settings — the key in this browser (design §4.3): lock now, the auto-lock times, the backup file again
// (or prove one), the hex export (passphrase every time, behind a hold; shown once, never kept), storage persistence,
// and wiping the key from this browser (with a confirmation; without a verified backup the key is gone for good).
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useT } from "@/app/lang";
import { Callout, Field, Hex, Key, KeySeal, Switch, TextInput, short } from "@/ui";
import { bytesToHex } from "@/protocol/bytes";
import { VAULT, isVaultError } from "@/mainnet/vault";
import { watchExtras } from "@/mainnet/flows";
import { saveText } from "../lib/download";
import { useMw } from "./ctx";
import { forgetWatchList, useWatchList } from "./data";
import { OneKeyNote } from "./Start";
import { Flow, useVaultError } from "./ui";
import { BackupSteps, Gate, Persistence } from "./gate";

const HEX_SHOWN_MS = 60_000;

function ExportHex() {
  const t = useT();
  const { vault } = useMw();
  const verr = useVaultError();
  const [pass, setPass] = useState("");
  const [ok, setOk] = useState(false);
  const [shown, setShown] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const out = useRef<HTMLElement>(null);
  const timer = useRef<number | null>(null);
  const copied = useRef(false);
  const [didCopy, setDidCopy] = useState(false);
  const hide = () => {
    if (out.current) out.current.textContent = "";
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    // a copied key does not stay on the clipboard (keys review P2-6); a browser that refuses leaves it to the user
    if (copied.current) {
      copied.current = false;
      try { void navigator.clipboard?.writeText("").catch(() => {}); } catch { /* no clipboard */ }
    }
    setDidCopy(false);
    setShown(false);
  };
  const copy = () => {
    const v = out.current?.textContent;
    if (!v) return;
    copied.current = true;
    setDidCopy(true);
    try { void navigator.clipboard?.writeText(v).catch(() => {}); } catch { /* no clipboard */ }
  };
  useEffect(() => hide, []);
  const reveal = async () => {
    setErr(null);
    try {
      // the key goes straight to the element (never into React state, storage or a URL) and is cleared after a minute
      const hex = await vault.withSecret("export-hex", (sk) => bytesToHex(sk), { passphrase: pass });
      setPass("");
      setShown(true);
      requestAnimationFrame(() => { if (out.current) out.current.textContent = hex; });
      timer.current = window.setTimeout(hide, HEX_SHOWN_MS);
    } catch (e) { setErr(isVaultError(e, "wrong-passphrase") ? t("mw.pay.passWrong") : verr(e)); }
  };
  return (
      <div className="mw-form">
        <Callout tone="alarm" title={t("mw.set.hexWarnT")}>{t("mw.set.hexWarnB")}</Callout>
        {/* never read aloud (keys review P2-6): only the status line below is announced, without the key */}
        <div className={shown ? "mw-secret on" : "mw-secret"}>
          <code ref={out} className="mono mw-break" aria-hidden="true" />
          {shown && (
            <div className="mw-actions">
              <Key size="sm" icon="copy" onClick={copy}>{t("mw.set.hexCopy")}</Key>
              <Key size="sm" variant="quiet" onClick={hide}>{t("mw.set.hexHide")}</Key>
            </div>
          )}
        </div>
        <p className="t-small mw-dim" role="status">{shown ? (didCopy ? t("mw.set.hexCopied") : t("mw.set.hexShown")) : ""}</p>
        {!shown && (
          <>
            <Field label={t("mw.pass.label")} help={t("mw.set.hexPass")} error={err ?? undefined}>
              <TextInput type="password" autoComplete="current-password" value={pass} onChange={setPass} />
            </Field>
            <Switch checked={ok} onChange={setOk} label={t("mw.set.hexOk")} />
            <Key variant="danger" hold disabled={!pass || !ok} onAct={() => void reveal()}>{t("mw.set.hexHold")}</Key>
          </>
        )}
      </div>
  );
}

function Wipe() {
  const t = useT();
  const { vault, state, me, entries } = useMw();
  const verr = useVaultError();
  const [word, setWord] = useState("");
  const [unbacked, setUnbacked] = useState(false);
  const [journal, setJournal] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const openEntries = me ? entries.filter((e) => e.pub === me.pub && ["signed", "sent", "mempool", "confirmed"].includes(e.state)).length : 0;
  const need = t("mw.set.wipeWord");
  const ready = word.trim().toLowerCase() === need.toLowerCase() && (state.backedUp || unbacked);
  const go = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setErr(null);
    const pub = me?.pub ?? null;
    try {
      await vault.wipe({ confirmUnbacked: !state.backedUp, journal: journal && openEntries === 0, takeOver: true });
      // the watched issuers go with the key: they tell whom this key was paid by (keys review P2-8)
      if (pub) forgetWatchList(pub);
    } catch (x) { setErr(verr(x)); }
  };
  return (
      <form className="mw-form" onSubmit={go}>
        <p className="t-small">{state.backedUp ? t("mw.set.wipeB") : t("mw.set.wipeNoBackup")}</p>
        {openEntries > 0 && <Callout tone="alarm">{t("mw.set.wipeOpen", { n: openEntries })}</Callout>}
        {!state.backedUp && <Switch checked={unbacked} onChange={setUnbacked} label={t("mw.set.wipeUnbacked")} />}
        <Switch checked={journal} onChange={setJournal} disabled={openEntries > 0} label={t("mw.set.wipeJournal")} help={t("mw.set.wipeJournalB")} />
        <Field label={t("mw.set.wipeType", { word: need })}>
          <TextInput value={word} onChange={setWord} autoComplete="off" />
        </Field>
        <Key variant="danger" type="submit" disabled={!ready}>{t("mw.set.wipeGo")}</Key>
        {err && <Callout tone="alarm">{err}</Callout>}
      </form>
  );
}

export function SettingsScreen() {
  const t = useT();
  const { vault, state, me } = useMw();
  const verr = useVaultError();
  const [watch] = useWatchList(me?.pub ?? null);
  const [msg, setMsg] = useState<string | null>(null);
  const key = state.key;
  const backupAgain = async () => {
    setMsg(null);
    try {
      const b = await vault.exportBackup({ extras: watchExtras(watch) });
      saveText(b.json, b.filename);
      setMsg(t("mw.set.backupSaved", { file: b.filename }));
    } catch (e) { setMsg(verr(e)); }
  };
  return (
    <Gate vault={vault} state={state} backup={false}>
      <Flow
        title={t("mw.set.h")}
        side={(
          <section>
            <h2>{t("mw.set.whereT")}</h2>
            <ul className="mw-facts">
              <li>{t("mw.warn.key")}</li>
              <li>{t("mw.warn.storage")}</li>
              {/* an imported key may have come from a seed phrase (its source says "hex" either way): those words hold it too */}
              <li>{t("mw.set.noSeed")}{key?.source === "hex" && <> {t("mw.set.noSeedHex")}</>}</li>
            </ul>
            <Persistence />
            {key && <details className="pw-small"><summary>{t("mw.start.oneKeyT")}</summary><OneKeyNote address={key.address} /></details>}
          </section>
        )}
      >
        <div className="pw-steps">
          {key && (
            <section>
              <h2>{t("mw.set.keyT")}</h2>
              <div className="pw-chosen">
                <KeySeal pk={key.pub} size="md" />
                {/* before its backup is checked the key is shown short, nothing to copy (gate.tsx) */}
                <div>{state.backedUp ? <Hex value={key.address} head={10} tail={6} copy /> : <span className="mono">{short(key.address, 6, 4)}</span>}
                  <small>{t("mw.set.made", { at: new Date(key.createdAt).toISOString().slice(0, 10), how: t(`mw.set.src.${key.source}`) })}</small></div>
              </div>
              {state.backedUp && <details className="pw-small"><summary>{t("mw.set.pub")}</summary><Hex value={key.pub} head={12} tail={8} copy /></details>}
            </section>
          )}
          <section>
            <h2>{t("mw.set.backupT")}</h2>
            {state.backedUp ? (
              <>
                <p className="pw-help">{t("mw.set.backupB")}{key?.backedUpAt ? ` ${t("mw.p3.set.proven", { at: new Date(key.backedUpAt).toISOString().slice(0, 10) })}` : ""}</p>
                <Gate vault={vault} state={state} backup={false} unlocked why={t("mw.start.unlockForBackup")}>
                  <Key icon="down" onClick={() => void backupAgain()}>{t("mw.set.backupGo")}</Key>
                </Gate>
                {msg && <p role="status">{msg}</p>}
              </>
            ) : (
              // not checked yet: the backup step itself (download, load back, passphrase), as on the start
              <BackupSteps />
            )}
          </section>
          <section>
            <h2>{t("mw.set.lockT")}</h2>
            <p className="pw-help">{t("mw.set.lockB", { idle: VAULT.IDLE_LOCK_MS / 60_000, hidden: VAULT.HIDDEN_LOCK_MS / 60_000 })}</p>
            {state.status === "unlocked" ? <Key icon="lock" onClick={() => vault.lock("manual")}>{t("mw.top.lock")}</Key> : <p>{t("mw.top.locked")}</p>}
          </section>
          <section className="pw-folds">
            <details className="pw-small">
              <summary>{t("mw.set.hexT")}</summary>
              <Gate vault={vault} state={state} backup={false} unlocked why={t("mw.set.hexUnlock")}><ExportHex /></Gate>
            </details>
            <details className="pw-small">
              <summary>{t("mw.set.wipeT")}</summary>
              <Wipe />
            </details>
          </section>
        </div>
      </Flow>
    </Gate>
  );
}
