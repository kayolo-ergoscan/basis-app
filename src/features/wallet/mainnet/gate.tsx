// The gates of the mainnet wallet screens, and the key's backup step they lead to.
// A key made (or imported) here goes straight to Home; its backup comes later, but before anything can bring value to
// it. Until the backup is checked (the vault's «backed up»: the file loaded back and decrypted with the passphrase, or a
// key restored from its own backup file), every screen that would show the key's address, a payment request, the
// key to share, the project button or the reserve shows the backup step first, and then itself: the person carries on
// where they were going. Signing is refused by the vault until then anyway (vault.ts, "not-backed-up").
import { useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";
import { useT } from "@/app/lang";
import { Callout, Field, Icon, Key, TextInput, short } from "@/ui";
import type { MainnetVault, VaultState } from "@/mainnet/vault";
import { watchExtras } from "@/mainnet/flows";
import { saveText } from "../lib/download";
import { useMw } from "./ctx";
import { useWatchList } from "./data";
import { Flow, Track, UnlockCard, cx, useVaultError } from "./ui";

/** The four warnings of a mainnet key: small amounts, the key only here, browsers that forget, an experiment. */
export function WarnList() {
  const t = useT();
  return (
    <ul className="mw-warn-list">
      <li><Icon name="warn" size={16} />{t("mw.warn.small")}</li>
      <li><Icon name="lock" size={16} />{t("mw.warn.key")}</li>
      <li><Icon name="info" size={16} />{t("mw.warn.storage")}</li>
      <li><Icon name="info" size={16} />{t("mw.warn.experimental")}</li>
    </ul>
  );
}

const MAX_FILE = 256 * 1024;

export async function readFile(e: ChangeEvent<HTMLInputElement>): Promise<string | null> {
  const f = e.target.files?.[0];
  e.target.value = "";
  if (!f || f.size > MAX_FILE) return null;
  try { return await f.text(); } catch { return null; }
}

/** Key made, not yet backed up: download the file, then load it back with the passphrase. Until the backup is checked
 *  the key is shown short (its seal and the ends of its address): nothing here can be copied to send ERG to. */
export function BackupSteps() {
  const t = useT();
  const { vault, state, me } = useMw();
  const verr = useVaultError();
  const [watch] = useWatchList(me?.pub ?? null);
  const [downloaded, setDownloaded] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const download = async () => {
    setErr(null);
    try {
      const b = await vault.exportBackup({ extras: watchExtras(watch) });
      saveText(b.json, b.filename);
      setDownloaded(true);
    } catch (e) { setErr(verr(e)); }
  };
  const verify = async (e: FormEvent) => {
    e.preventDefault();
    if (!text || !pass || busy) return;
    setBusy(true);
    setErr(null);
    try { await vault.verifyBackup(text, pass); setPass(""); } catch (x) { setErr(verr(x)); } finally { setBusy(false); }
  };
  const key = state.key!;
  const locked = state.status !== "unlocked" && !downloaded;
  // one thing to do at a time: the file, then the proof that it opens
  return (
    <div className="pw-steps">
      <section>
        <h2>{downloaded ? t("mw.p3.backup.saved") : t("mw.start.s2")}</h2>
        {!downloaded && <p className="pw-help">{t("mw.start.s2b")}</p>}
        {locked ? (
          <UnlockCard vault={vault} state={state} why={t("mw.start.unlockForBackup")} />
        ) : (
          <Key variant={downloaded ? "quiet" : "primary"} size={downloaded ? undefined : "lg"} icon="down" block={!downloaded} onClick={() => void download()}>{downloaded ? t("mw.start.downloadAgain") : t("mw.start.download")}</Key>
        )}
      </section>
      {downloaded && (
        <section data-shown="">
          <h2>{t("mw.start.s3")}</h2>
          <p className="pw-help">{t("mw.start.s3b")}</p>
          <form className="mw-form" onSubmit={verify}>
            <input ref={input} type="file" accept="application/json,.json" className="sr-only" tabIndex={-1} onChange={async (e) => { setErr(null); setText(await readFile(e)); }} />
            <Key variant={text ? "default" : "primary"} size="lg" block icon={text ? "check" : "in"} onClick={() => input.current?.click()}>{text ? t("mw.start.fileLoaded") : t("mw.start.fileLoad")}</Key>
            {text && (
              <>
                <Field label={t("mw.pass.label")}>
                  <TextInput type="password" autoComplete="current-password" value={pass} onChange={setPass} />
                </Field>
                <Key variant="primary" size="lg" type="submit" block disabled={!pass || busy}>{busy ? t("mw.start.deriving") : t("mw.start.verify")}</Key>
              </>
            )}
          </form>
        </section>
      )}
      {err && <Callout tone="alarm">{err}</Callout>}
      <p className="pw-help">{t("mw.start.yourKey")}: <span className="mono">{short(key.address, 6, 4)}</span></p>
    </div>
  );
}

/** navigator.storage.persist(): granted, refused, unknown; ask again from a click. */
export function Persistence() {
  const t = useT();
  const { vault, state } = useMw();
  const p = state.persisted;
  return (
    <p className={cx("t-small", p !== true && "mw-dim")}>
      {p === true ? t("mw.persist.yes") : p === false ? t("mw.persist.no") : t("mw.persist.unknown")}{" "}
      {p !== true && <button type="button" className="textlink" onClick={() => void vault.requestPersistence()}>{t("mw.persist.ask")}</button>}
    </p>
  );
}

/** The backup step in place of a screen that would bring value to the key; once the file is checked, the screen behind it
 *  opens by itself. The four warnings of a key stand beside it: this is where they matter. */
export function BackupFirst({ later }: { later?: ReactNode }) {
  const t = useT();
  return (
    <Flow title={t("mw.gate.backupT")} lede={t("mw.gate.backupB")} top={<Track road="get" at={1} />}
      side={<><section><h2>{t("mw.p3.warn.t")}</h2><WarnList /></section><Persistence />{later}</>}>
      <BackupSteps />
    </Flow>
  );
}

/** Shows `children` only when the key exists, is backed up and (when asked) unlocked; otherwise the next step: the key
 *  set-up, the backup step (in place, then the screen), or the unlock card. */
export function Gate({ vault, state, backup = true, unlocked = false, children, why }: { vault: MainnetVault; state: VaultState; backup?: boolean; unlocked?: boolean; children: ReactNode; why?: ReactNode }) {
  const t = useT();
  if (state.status === "none" || state.status === "damaged") {
    return (
      <Callout tone="info" title={t("mw.gate.noKeyT")}>
        <p>{t("mw.gate.noKeyB")}</p>
        <Key variant="primary" to="/wallet/mainnet/setup">{t("mw.gate.setup")}</Key>
      </Callout>
    );
  }
  if (backup && !state.backedUp) return <BackupFirst />;
  if (unlocked && state.status !== "unlocked") return <UnlockCard vault={vault} state={state} why={why} />;
  return <>{children}</>;
}
