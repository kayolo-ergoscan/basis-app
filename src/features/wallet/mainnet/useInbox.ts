// The signed list of every note to this key (inbox.ts), shared by Home and Receive: one token per tab, one answer, asked
// again every 2 minutes while a screen shows it and the tab is visible (as the payers' pairs were), so well under the
// tracker's 30 reads in 10 minutes. After the passphrase is typed the list opens by itself: the key signs the request
// ONCE per unlock (the vault's own purpose "inbox": a read for our tracker, moves nothing). A refresh only sends the
// kept signature again and never touches the key, so it does not push back the automatic lock. «Forget» drops the
// signature and the list, and nothing is signed again until the person asks or the key is unlocked anew.
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useT } from "@/app/lang";
import { TRACKER_NFT, signInbox, type InboxToken } from "@/mainnet/tx";
import { localProblem, type Problem } from "@/mainnet/net";
import { isVaultError, type MainnetVault } from "@/mainnet/vault";
import { useMw } from "./ctx";
import { net, resource, useResource, type Resource } from "./data";
import { useVaultError } from "./ui";
import { dropToken, dropTokensExcept, inboxUntil, probeInbox, readInbox, readToken, saveToken } from "./inbox";
import type { InboxList } from "./people";
import type { InboxItem } from "./inbox";

export const INBOX_EVERY_MS = 120_000;
/** After a 429 the wallet's own refresh waits this long (the tracker counts reads per 10 minutes). */
const BUSY_WAIT_MS = 5 * 60_000;

type Value =
  | { k: "list"; items: InboxItem[]; refused: number }
  /** 404: this tracker has no such list. */
  | { k: "closed" }
  /** 401: the signature was not taken. */
  | { k: "notTaken"; why: string }
  | { k: "off" };

const nowMs = () => net().clock.now();
const res = (pub: string): Resource<Value> => resource<Value>(`inbox:${pub}`, async (o) => {
  for (;;) {
    const token = tokenOf(pub);
    if (!token) return { ok: true, value: { k: "off" } };
    const a = await readInbox(pub, token, nowMs(), { priority: o.priority });
    // forgotten while the answer was on its way, or signed again since: the answer to the old signature is not shown
    if (tokenOf(pub) !== token) continue;
    if (a.kind === "list") return { ok: true, value: { k: "list", items: a.items, refused: a.refused } };
    if (a.kind === "closed") {
      setToken(pub, null);
      return { ok: true, value: a.status === 404 ? { k: "closed" } : { k: "notTaken", why: a.reason ?? "401" } };
    }
    return { ok: false, problem: a.kind === "busy" ? { ...localProblem("busy"), retryInMs: BUSY_WAIT_MS } : localProblem("network", a.reason) };
  }
});

// ─── the token of this tab ──────────────────────────────────────────────────────────────────────

const tokens = new Map<string, InboxToken | null>();
const subs = new Set<() => void>();
/** The key's token (the same object until it changes): this page's, else the one kept in the tab's session storage. */
function tokenOf(pub: string): InboxToken | null {
  const now = Math.floor(nowMs() / 1000);
  let t = tokens.get(pub);
  if (t === undefined) tokens.set(pub, (t = readToken(pub, now)));
  // about to expire: not used any more
  if (t && Number(t.until) - now < 60) { tokens.set(pub, (t = null)); dropToken(pub); }
  return t;
}
function setToken(pub: string, token: InboxToken | null) {
  tokens.set(pub, token);
  if (token) saveToken(pub, token); else dropToken(pub);
  for (const f of [...subs]) f();
}
const hasToken = (pub: string | null) => !!pub && !!tokens.get(pub);

/** Unlocks after which the request was already signed, or «Forget» was pressed: no more by itself. */
const settled = new Set<string>();

/** The key left this browser or was replaced: its signature and its list go with it (all of them for null). */
export function leaveInbox(keep: string | null): void {
  dropTokensExcept(keep);
  for (const pub of [...tokens.keys()]) if (pub !== keep) { tokens.delete(pub); settled.delete(pub); res(pub).put({ k: "off" }); }
  for (const f of [...subs]) f();
}

// ─── the hook ───────────────────────────────────────────────────────────────────────────────────

export type InboxState =
  | { k: "list"; list: InboxList; at: number; problem: Problem | null }
  | { k: "reading" }
  /** Not asked yet: the key is locked, not backed up, or the list was forgotten. */
  | { k: "ask" }
  /** The person pressed «show» on a locked key: the passphrase, then the list. */
  | { k: "unlock" }
  | { k: "closed" }
  | { k: "failed"; text: string | null; problem: Problem | null };

export interface Inbox {
  state: InboxState;
  /** Opens the list, or reads it again. */
  show: () => void;
  forget: () => void;
  loading: boolean;
  /** When this tab's signature stops being valid (unix seconds), or null. */
  until: number | null;
}

export function useInbox(me: string | null): Inbox {
  const t = useT();
  const verr = useVaultError();
  const { vault, state } = useMw();
  const r = me ? res(me) : null;
  if (me && !tokens.has(me)) tokenOf(me);
  const has = useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => hasToken(me), () => false);
  const snap = useResource(r, { everyMs: INBOX_EVERY_MS, enabled: has });
  const [step, setStep] = useState<{ k: "none" | "unlock" | "working" } | { k: "failed"; text: string | null } | { k: "closed" }>({ k: "none" });
  const ready = state.status === "unlocked" && state.backedUp;

  const sign = useCallback(async () => {
    if (!me || !r) return;
    settled.add(me);
    const until = inboxUntil(nowMs(), Date.now());
    if (until === null) return setStep({ k: "failed", text: t("mw.in.clock") });
    setStep({ k: "working" });
    try {
      const token = await vault.withSecret("inbox", (sk) => signInbox(sk, me, TRACKER_NFT, until));
      r.put({ k: "off" });
      setToken(me, token);
      void r.load({ priority: "user" });
      setStep({ k: "none" });
    } catch (e) {
      setStep(isVaultError(e, "locked") ? { k: "unlock" } : { k: "failed", text: verr(e) });
    }
  }, [me, r, vault, t, verr]);

  // a new unlock may sign once more by itself
  useEffect(() => { if (me && state.status === "locked") settled.delete(me); }, [me, state.status]);
  useEffect(() => {
    if (me && ready && !has && !settled.has(me) && snap.value?.k !== "closed") void sign();
  }, [me, ready, has, snap.value, sign]);

  const show = useCallback(() => {
    if (!me || !r) return;
    if (has) { void r.load({ priority: "user" }); return; }
    if (ready) { void sign(); return; }
    // locked: first ask whether this tracker has the list at all, so nobody types the passphrase for nothing
    setStep({ k: "working" });
    void probeInbox(me, nowMs()).then((p) => {
      if (p === "open") settled.delete(me);
      setStep(p === "open" ? { k: "unlock" } : p === "closed" ? { k: "closed" } : { k: "failed", text: p === "busy" ? t("mw.in.busy") : null });
    });
  }, [me, r, has, ready, sign, t]);

  const forget = useCallback(() => {
    if (!me || !r) return;
    settled.add(me);
    setToken(me, null);
    r.put({ k: "off" });
    setStep({ k: "none" });
  }, [me, r]);

  const v = snap.value;
  let s: InboxState;
  if (has && v?.k === "list") s = { k: "list", at: snap.at!, problem: snap.problem, list: { items: v.items, refused: v.refused, staleAt: snap.problem ? snap.at : null } };
  else if (step.k === "working") s = { k: "reading" };
  else if (step.k === "unlock" && !ready) s = { k: "unlock" };
  else if (step.k === "closed" || (!has && v?.k === "closed")) s = { k: "closed" };
  else if (step.k === "failed") s = { k: "failed", text: step.text, problem: null };
  else if (has) s = snap.problem ? { k: "failed", text: t(snap.problem.kind === "busy" ? "mw.in.busy" : "mw.in.failed"), problem: null } : { k: "reading" };
  else if (v?.k === "notTaken") s = { k: "failed", text: t("mw.in.notTaken", { why: v.why }), problem: null };
  else if (ready && me && !settled.has(me)) s = { k: "reading" };
  else s = { k: "ask" };
  return { state: s, show, forget, loading: snap.loading || step.k === "working", until: has && me ? Number(tokens.get(me)?.until ?? 0) || null : null };
}

const NOBODY: readonly InboxItem[] = Object.freeze([]);
/** The list as this tab already has it (nothing is signed or asked). */
export function useInboxSeen(me: string): readonly InboxItem[] {
  const v = useResource(me ? res(me) : null, { enabled: false }).value;
  return v?.k === "list" ? v.items : NOBODY;
}

/** The key was locked: this tab's signatures and lists go. The next unlock signs anew. A no-op when none is here. */
export function lockInbox(): void { leaveInbox(null); }

const watched = new WeakSet<object>();
/** Drops them at every lock of this vault, whether or not a wallet screen is open. */
export function lockInboxWith(v: Pick<MainnetVault, "subscribe" | "getState">): void {
  if (watched.has(v)) return;
  watched.add(v);
  v.subscribe(() => { if (v.getState().status === "locked") lockInbox(); });
}
