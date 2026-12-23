// The mainnet wallet's data: the vault (one per page, auto-lock wired once), its journal, the answers it polls
// (design §6.4: every request through the one start queue, nothing while the tab is hidden, failed polls back off
// 30 s → 10 min), the watched issuers kept in this browser, and the journal watcher that follows signed transactions
// to depth 2 and sends the same bytes again when one was dropped.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getMainnetVault, attachAutoLock, blocksNewT1, blocksNewT1In, isOpenState, type JournalEntry, type MainnetVault, type VaultState } from "@/mainnet/vault";
import { backoffMs, localProblem, walletNet, type NetOptions, type Problem, type Result, type UnspentBox, type WalletNet } from "@/mainnet/net";
import { FAILED_FOLLOW_BLOCKS, WATCH_STORAGE_KEY, depthAt, failedAtOf, followsFailed, followsFinal, nextTrackState, ownReserve, parseWatchStore, refundStartExpired, trackedGate, trustedNft, type OwnReserve, type TrackedGate, type TrackedRef, type WatchedIssuer } from "@/mainnet/flows";
import { boundToUs, trackerClient, type Priority, type TrackedReserve } from "@/chain/ours";
import { RESERVE_TREE_HEX, TOKEN_RESERVE_TREE_HEX, boxIdHolds, checkReserveRoot, isWalletDenom, readReserve, reserveTreeEmpty, tokenIdOf, type Denomination, type ReserveRootRule } from "@/mainnet/tx";

// ─── the vault ──────────────────────────────────────────────────────────────────────────────────

let vaultP: Promise<MainnetVault> | null = null;
let vaultNow: MainnetVault | null = null;
let stopAutoLock: (() => void) | null = null;

function loadVault(): Promise<MainnetVault> {
  if (!vaultP) {
    vaultP = getMainnetVault().then((v) => {
      if (!stopAutoLock && typeof window !== "undefined") stopAutoLock = attachAutoLock(v);
      vaultNow = v;
      return v;
    });
    vaultP.catch(() => { vaultP = null; });
  }
  return vaultP;
}

/** The page's one vault (null while it opens). */
/** Opens the vault ahead of a switch to the wallet (src/app/motion.ts waits for it with the page's chunk), so the page
 *  shows its screen at once instead of a loading frame. The same one vault the page then uses. */
export const warmVault = (): Promise<unknown> => loadVault();

/** The first answer a mainnet screen waits for on a switch (UI_KIT §8, «warm»): the reserve's gate, so the Reserve
 *  screen opens with its card or its form, never with «Loading…» that the card then pushes down (clear round 26.11:
 *  Home's reserve row leads there). The ERG gate only (a switch knows the path, not ?d=); none while a T1 of this
 *  browser is open (the screen follows that one and does not read the gate). */
function screenRes(pathname: string): Resource<unknown> | null {
  const v = vaultNow;
  if (pathname !== "/wallet/mainnet/reserve" || !v) return null;
  const s = v.getState();
  const pub = s.key?.pub;
  if (!pub || !s.backedUp) return null;
  if (v.journal.getSnapshot().some((e) => e.pub === pub && e.kind === "t1" && blocksNewT1In(e, "erg"))) return null;
  return R.t1Gate(pub);
}
export function screenReady(pathname: string): boolean {
  const s = screenRes(pathname)?.getSnapshot();
  return !s || s.at !== null || s.problem !== null;
}
/** `priority`: "user" for a switch that waits for it, "poll" for the shell's read ahead (after the screen's own reads). */
export const warmScreen = (pathname: string, priority: Priority = "user"): Promise<unknown> =>
  loadVault().then(() => (screenReady(pathname) ? undefined : screenRes(pathname)?.load({ priority })));

export function useVault(): { vault: MainnetVault | null; failed: boolean } {
  // an open vault (an earlier visit, or a switch that opened it first) is there from the first render
  const [s, setS] = useState<{ vault: MainnetVault | null; failed: boolean }>(() => ({ vault: vaultNow, failed: false }));
  useEffect(() => {
    if (vaultNow && s.vault === vaultNow) return;
    let live = true;
    loadVault().then((vault) => { if (live) setS({ vault, failed: false }); }, () => { if (live) setS({ vault: null, failed: true }); });
    return () => { live = false; };
  }, []);
  return s;
}

const LOADING: VaultState = Object.freeze({ status: "loading", key: null, backedUp: false, lockReason: null, missing: [], persisted: null, v: 0 }) as VaultState;
const noSub = () => () => {};

export function useVaultState(vault: MainnetVault | null): VaultState {
  return useSyncExternalStore(vault ? vault.subscribe : noSub, vault ? vault.getState : () => LOADING, () => LOADING);
}

const NO_ENTRIES: readonly JournalEntry[] = Object.freeze([]);
export function useJournal(vault: MainnetVault | null): readonly JournalEntry[] {
  return useSyncExternalStore(vault ? vault.journal.subscribe : noSub, vault ? vault.journal.getSnapshot : () => NO_ENTRIES, () => NO_ENTRIES);
}

// ─── visibility and the wallet's network ────────────────────────────────────────────────────────

const isHidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";
const subVisibility = (f: () => void) => {
  if (typeof document === "undefined") return () => {};
  document.addEventListener("visibilitychange", f);
  return () => document.removeEventListener("visibilitychange", f);
};
export const useVisible = (): boolean => useSyncExternalStore(subVisibility, () => !isHidden(), () => true);

export const net: () => WalletNet = walletNet;

// ─── polled answers ─────────────────────────────────────────────────────────────────────────────

export interface Snap<T> {
  value: T | null;
  problem: Problem | null;
  /** When the last good answer came. */
  at: number | null;
  /** The block height when it was read (per-block answers). */
  height: number | null;
  loading: boolean;
  failures: number;
  /** A failed answer: not before this. */
  retryAt: number | null;
}

const EMPTY: Snap<never> = Object.freeze({ value: null, problem: null, at: null, height: null, loading: false, failures: 0, retryAt: null });

/** One answer the wallet keeps asking for (shared by every screen that shows it). */
export class Resource<T> {
  #snap: Snap<T> = EMPTY;
  #subs = new Set<() => void>();
  #inflight: Promise<void> | null = null;
  constructor(private readonly fetcher: (o: NetOptions) => Promise<Result<T>>) {}
  readonly getSnapshot = (): Snap<T> => this.#snap;
  readonly subscribe = (f: () => void): (() => void) => {
    this.#subs.add(f);
    return () => { this.#subs.delete(f); };
  };
  #set(p: Partial<Snap<T>>) {
    this.#snap = { ...this.#snap, ...p };
    for (const f of [...this.#subs]) f();
  }
  /** Asks now (one at a time). */
  load(o: { priority?: Priority; height?: number | null } = {}): Promise<void> {
    if (this.#inflight) return this.#inflight;
    this.#set({ loading: true });
    this.#inflight = this.fetcher({ priority: o.priority ?? "poll" })
      .then((r) => {
        if (r.ok) this.#set({ value: r.value, problem: null, at: Date.now(), height: o.height ?? this.#snap.height, loading: false, failures: 0, retryAt: null });
        else {
          const failures = this.#snap.failures + 1;
          const wait = r.problem.kind === "aborted" ? 0 : r.problem.retryInMs ?? backoffMs(failures);
          this.#set({ problem: r.problem, loading: false, failures, retryAt: Date.now() + wait });
        }
      })
      .finally(() => { this.#inflight = null; });
    return this.#inflight;
  }
  /** Replaces the value (after the wallet's own action changed it). */
  put(value: T) { this.#set({ value, problem: null, at: Date.now(), failures: 0, retryAt: null }); }
}

const cache = new Map<string, Resource<unknown>>();
export function resource<T>(key: string, fetcher: (o: NetOptions) => Promise<Result<T>>): Resource<T> {
  let r = cache.get(key) as Resource<T> | undefined;
  if (!r) {
    r = new Resource<T>(fetcher);
    cache.set(key, r as Resource<unknown>);
  }
  return r;
}

export interface PollOptions {
  /** Ask again this long after the last answer. */
  everyMs?: number;
  /** Ask once per block: when `height` differs from the height of the last answer. */
  height?: number | null;
  enabled?: boolean;
  /** The priority of its first read: "user" for what the person waits for on this screen (the later ones are polls). */
  first?: Priority;
}

export type View<T> = Snap<T> & { refresh: () => Promise<void> };

/** Asks `res` now when it is due, or sets the timer for when it will be (returns what clears it). */
function keepFresh(res: Resource<unknown>, everyMs: number | undefined, height: number | null | undefined, perBlock: boolean, first?: Priority): (() => void) | undefined {
  const s = res.getSnapshot();
  const now = Date.now();
  if (s.loading) return;
  if (s.retryAt !== null && s.retryAt > now) {
    const id = setTimeout(() => void res.load({ height }), s.retryAt - now);
    return () => clearTimeout(id);
  }
  const blockDue = perBlock && height != null && s.height !== height;
  const neverRead = s.at === null && s.retryAt === null;
  const timeDue = everyMs != null && (s.at === null || now - s.at >= everyMs);
  if (neverRead || blockDue || timeDue) { void res.load(neverRead ? { height, priority: first } : { height }); return; }
  if (everyMs != null && s.at !== null) {
    const id = setTimeout(() => void res.load({ height }), s.at + everyMs - now);
    return () => clearTimeout(id);
  }
  return;
}

/** Several answers of one kind at once (the pairs of the payers): each kept fresh as useResource does. */
export function useResources<T>(list: readonly Resource<T>[], everyMs: number): readonly Snap<T>[] {
  const visible = useVisible();
  const last = useRef<readonly Snap<T>[]>([]);
  const sub = useCallback((f: () => void) => { const off = list.map((r) => r.subscribe(f)); return () => { for (const o of off) o(); }; }, [list]);
  const get = useCallback(() => {
    const now = list.map((r) => r.getSnapshot());
    if (now.length !== last.current.length || now.some((s, i) => s !== last.current[i])) last.current = now;
    return last.current;
  }, [list]);
  const snaps = useSyncExternalStore(sub, get, get);
  useEffect(() => {
    if (!visible) return;
    const off = list.map((r) => keepFresh(r as Resource<unknown>, everyMs, undefined, false));
    return () => { for (const o of off) o?.(); };
  }, [list, everyMs, visible, snaps]);
  return snaps;
}

/** Keeps `res` fresh while this component shows it and the tab is visible. */
export function useResource<T>(res: Resource<T> | null, o: PollOptions = {}): View<T> {
  const snap = useSyncExternalStore(res ? res.subscribe : noSub, res ? res.getSnapshot : () => EMPTY as Snap<T>, () => EMPTY as Snap<T>);
  const visible = useVisible();
  const enabled = (o.enabled ?? true) && !!res;
  const perBlock = o.height !== undefined;
  const { everyMs, height, first } = o;
  useEffect(() => (enabled && res && visible ? keepFresh(res as Resource<unknown>, everyMs, height, perBlock, first) : undefined), [enabled, res, visible, everyMs, height, perBlock, first, snap]);
  const refresh = useCallback(() => (res ? res.load({ priority: "user", height }) : Promise.resolve()), [res, height]);
  return useMemo(() => ({ ...snap, refresh }), [snap, refresh]);
}

// The wallet's shared answers.
/** A resource key's denomination suffix: none for ERG (the keys are what they were). */
const denomKey = (d: Denomination): string => (d === "erg" ? "" : `:${d}`);

/** The token ids the tracker serves as reserve collateral (its /config/reserve-collateral `denominations`,
 *  "token:<id>" entries), and the token contract's P2S it serves (it must be ours: tokenReserveAddress). */
export async function collateralOf(o?: NetOptions): Promise<Result<{ tokens: string[]; tokenP2s: string }>> {
  const a = await trackerClient.collateralConfig({ signal: o?.signal, priority: o?.priority });
  if (!a.ok) return { ok: false, problem: localProblem(a.kind === "timeout" ? "timeout" : "network", a.message.slice(0, 200)) };
  const tokens = a.data.denominations.flatMap((d) => { const m = /^token:([0-9a-f]{64})$/.exec(d.id.toLowerCase()); return m ? [m[1]] : []; });
  return { ok: true, value: { tokens: [...new Set(tokens)], tokenP2s: a.data.tokenP2s } };
}

export const R = {
  trackerState: () => resource("state", (o) => net().trackerState(o)),
  reservesOf: (pk: string) => resource(`reserves:${pk}`, (o) => net().reservesOf(pk, o)),
  /** The tracker's reserves of a key as reserve NFTs (trackedRefs): which reserve is whose, for top-up and refund. */
  trackedOf: (pk: string) => resource(`tracked-of:${pk}`, (o) => trackedOf(pk, o)),
  /** Every reserve the tracker follows, in one answer (GET /reserves): what the payers' reserves hold now. Read whole or
   *  not at all: an entry the app cannot read makes it a failed read. */
  allReserves: () => resource("reserves", async (o): Promise<Result<TrackedReserve[]>> => {
    const a = await trackerClient.reserves({ signal: o.signal, priority: o.priority });
    if (!a.ok) return { ok: false, problem: localProblem(a.kind === "timeout" ? "timeout" : "network", a.message.slice(0, 200)) };
    return a.data.invalid === 0 ? { ok: true, value: a.data.list } : { ok: false, problem: localProblem("shape", "the tracker's list holds entries the wallet cannot read") };
  }),
  /** The tracker's side of a new T1 for a key (trackedGateOf): its own ERG reserve, one this wallet cannot prove, or none.
   *  The key's reserves it reads first are kept as reservesOf's answer, so no screen asks for them twice. */
  trackedGate: (pk: string, denom: Denomination = "erg") => resource(`tracked-gate:${pk}${denomKey(denom)}`, (o) => {
    const n = net();
    return trackedGateOf(pk, o, {
      box: n.box, txOutputs: n.txOutputs,
      reservesOf: async (k, ko) => { const l = await n.reservesOf(k, ko); if (l.ok) R.reservesOf(k).put(l.value); return l; },
    }, tokenIdOf(denom));
  }),
  /** What stops a new T1 for a key (t1GateOf): the tracker's side, then the chain's. */
  t1Gate: (pk: string, denom: Denomination = "erg") => resource(`t1-gate:${pk}${denomKey(denom)}`, (o) => {
    const n = net();
    return t1GateOf(pk, o, {
      box: n.box, txOutputs: n.txOutputs, reservesOnChain: n.reservesOnChain,
      reservesOf: async (k, ko) => { const l = await n.reservesOf(k, ko); if (l.ok) R.reservesOf(k).put(l.value); return l; },
    }, tokenIdOf(denom));
  }),
  /** The key's reserves as the chain shows them (/v1): what top-up and refund act on. */
  reservesOnChain: (pk: string, denom: Denomination = "erg") => resource(`chain-reserves:${pk}${denomKey(denom)}`, (o) => net().reservesOnChain(pk, { ...o, denom })),
  /** The box that holds a reserve NFT now (/v1). */
  reserveByNft: (nft: string) => resource(`reserve-nft:${nft}`, (o) => net().reserveByNft(nft, o)),
  /** One box by id (/v1): a box never changes, so a screen reads it once (the storage rent of a reserve box). */
  box: (id: string) => resource(`box:${id}`, (o) => net().box(id, o)),
  keyStatus: (pk: string) => resource(`key:${pk}`, (o) => net().keyStatus(pk, o)),
  pair: (issuer: string, recipient: string, denom: Denomination = "erg") => resource(`pair:${issuer}:${recipient}${denomKey(denom)}`, (o) => net().pairNote(issuer, recipient, { ...o, denom })),
  /** The tracker's served denominations (GET /config/reserve-collateral): which tokens it takes reserves in. */
  collateral: () => resource("collateral", (o) => collateralOf(o)),
  unspent: (address: string, tree: string) => resource(`unspent:${address}`, (o) => net().unspent(address, tree, o)),
  mempool: (address: string) => resource(`mempool:${address}`, (o) => net().mempool(address, o)),
};

// ─── watched issuers (this browser, per key) ────────────────────────────────────────────────────

const watchSubs = new Set<() => void>();
let watchText: string | null = null;
const readWatch = (): string | null => {
  try { return localStorage.getItem(WATCH_STORAGE_KEY); } catch { return watchText; }
};
const subWatch = (f: () => void) => {
  watchSubs.add(f);
  const onStorage = (e: StorageEvent) => { if (e.key === WATCH_STORAGE_KEY) f(); };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => { watchSubs.delete(f); if (typeof window !== "undefined") window.removeEventListener("storage", onStorage); };
};

/** Drops this key's watched issuers from this browser (with the key, on wipe: keys review P2-8). */
export function forgetWatchList(pub: string): void {
  const all = parseWatchStore(readWatch());
  delete all[pub];
  const next = Object.keys(all).length ? JSON.stringify(all) : null;
  watchText = next;
  try {
    if (next === null) localStorage.removeItem(WATCH_STORAGE_KEY);
    else localStorage.setItem(WATCH_STORAGE_KEY, next);
  } catch { /* private mode: nothing kept */ }
  for (const f of [...watchSubs]) f();
}

export function useWatchList(me: string | null): [WatchedIssuer[], (fn: (l: WatchedIssuer[]) => WatchedIssuer[]) => void] {
  const text = useSyncExternalStore(subWatch, readWatch, () => null);
  const list = useMemo(() => (me ? parseWatchStore(text)[me] ?? [] : []), [text, me]);
  const update = useCallback((fn: (l: WatchedIssuer[]) => WatchedIssuer[]) => {
    if (!me) return;
    const all = parseWatchStore(readWatch());
    all[me] = fn(all[me] ?? []);
    const next = JSON.stringify(all);
    watchText = next;
    try { localStorage.setItem(WATCH_STORAGE_KEY, next); } catch { /* private mode: kept for this page only */ }
    for (const f of [...watchSubs]) f();
  }, [me]);
  return [list, update];
}

// ─── the journal watcher ────────────────────────────────────────────────────────────────────────

/** Tx kinds the watcher follows on chain; notes follow the pair route instead. */
const ON_CHAIN = new Set(["t1", "withdraw", "redeem", "topup", "refund-start", "refund-end"]);
/** Kinds the wallet broadcasts itself (D1): a dropped one is sent again with the same bytes. */
const REBROADCAST = new Set(["t1", "withdraw", "topup", "refund-start", "refund-end"]);
const RESEND_EVERY_MS = 10 * 60_000;
/** A stuck entry's inputs are looked up at most this many per block (in turns), for a foreign spend. */
const INPUT_CHECKS_PER_BLOCK = 10;

/**
 * True when one of the entry's inputs is spent by another transaction (money review P2-1: every input, not only the
 * first; for a redemption that is its reserve box, P2-2): then it can never confirm. Large entries are checked in turns.
 */
export async function spentElsewhere(e: Pick<JournalEntry, "inputs" | "txId">, height: number, box: WalletNet["box"] = (id) => net().box(id)): Promise<boolean> {
  const n = e.inputs.length;
  const take = Math.min(n, INPUT_CHECKS_PER_BLOCK);
  const from = n > take ? (height * take) % n : 0;
  for (let i = 0; i < take; i++) {
    const b = await box(e.inputs[(from + i) % n]);
    if (b.ok && b.value.spentBy !== null && b.value.spentBy !== e.txId) return true;
  }
  return false;
}

/** A failed entry from before failure heights were kept: followed only if it failed within about 30 blocks' time. */
const FAILED_FOLLOW_MS = FAILED_FOLLOW_BLOCKS * 2 * 60_000;
const MEMPOOL_EVERY_MS = 30_000;

/** Follows the open entries of this key (design §6.4 "Pending transaction"): each one once per new block, the key's
 *  mempool every 30 s while one waits there; a dropped T1 or Withdraw is sent again (the same bytes, at most every 10
 *  minutes). A failed entry that was sent is still looked for during 30 blocks (the chain has the last word: it moves
 *  to confirmed if it shows up); a final one is checked again until depth 10 (a deep reorg). Renders nothing. */
export function useJournalWatcher(vault: MainnetVault | null, me: { pub: string; address: string } | null, height: number | null, entries: readonly JournalEntry[]) {
  const visible = useVisible();
  const open = useMemo(() => entries.filter((e) => me && e.pub === me.pub && ON_CHAIN.has(e.kind) && e.txId && e.sendAttempts > 0 &&
    (isOpenState(e.state) ||
      (height !== null && followsFinal(e, height) && e.retiredAt === null) ||
      (height !== null && followsFailed(e, height) && (failedAtOf(e) !== null || Date.now() - e.updatedAt < FAILED_FOLLOW_MS)))), [entries, me, height]);
  const mem = useResource(me ? R.mempool(me.address) : null, { everyMs: MEMPOOL_EVERY_MS, enabled: open.length > 0 });
  const checked = useRef(new Map<string, number>());
  const busy = useRef(false);
  useEffect(() => {
    if (!vault || !me || !visible || height === null || busy.current || open.length === 0) return;
    const due = open.filter((e) => checked.current.get(e.id) !== height);
    if (!due.length) return;
    busy.current = true;
    void (async () => {
      try {
        const inMempool = new Set((mem.value ?? []).map((t) => t.id));
        for (const e of due) {
          // a failed entry gets its failure height once; it is looked for until 30 blocks after it
          if (e.state === "failed" && failedAtOf(e) === null) await vault.journal.update(e.id, { meta: { failedAt: height } });
          const st = await net().txStatus(e.txId!);
          if (!st.ok) break;
          checked.current.set(e.id, height);
          let conflict = false, trackerBoxSpent = false;
          if (e.state !== "failed" && !st.value && !inMempool.has(e.txId!) && e.lastSendAt !== null && Date.now() - e.lastSendAt > 3 * 60_000) {
            if (e.kind === "redeem" && typeof e.meta.trackerBox === "string") {
              const b = await net().box(e.meta.trackerBox);
              trackerBoxSpent = b.ok && b.value.spentBy !== null;
            }
            conflict = await spentElsewhere(e, height);
          }
          const step = nextTrackState(e, { status: st.value, inMempool: inMempool.has(e.txId!), conflict, trackerBoxSpent, expired: refundStartExpired(e, height) });
          if (step) await vault.journal.update(e.id, { ...step, lastHeight: height });
          else if (e.lastHeight !== height) await vault.journal.update(e.id, { lastHeight: height });
          // a T1 or Withdraw nobody sees: the same bytes again (idempotent), at most every 10 minutes
          if (e.state !== "failed" && !st.value && !inMempool.has(e.txId!) && !conflict && REBROADCAST.has(e.kind) && (step?.state ?? e.state) === "sent" &&
              e.lastSendAt !== null && Date.now() - e.lastSendAt > RESEND_EVERY_MS) {
            await resend(vault, e);
          }
        }
      } catch { /* the next block tries again */ } finally { busy.current = false; }
    })();
  }, [vault, me, visible, height, open, mem.value]);
  // a completed refund closed the reserve: once the completion is 10 deep, the key may create a new one (the journal's
  // one-reserve rule); checked once per block while it is due, so a tab that was closed at depth 10 catches up
  const retireDue = useMemo(() => {
    if (!me || height === null) return null;
    // every denomination's T1 (one per key and denomination): the first whose completion is deep enough
    const nfts = new Set(entries.filter((e) => e.pub === me.pub && blocksNewT1(e) && e.state === "final").map((e) => e.inputs[0]));
    return entries.find((e) => e.pub === me.pub && e.kind === "refund-end" && e.state === "final" && nfts.has(String(e.meta.nft)) && depthAt(e.inclusionHeight, height) >= RETIRE_DEPTH) ?? null;
  }, [entries, me, height]);
  useEffect(() => {
    if (!vault || !me || !visible || height === null || !retireDue) return;
    void retireReserveOf(vault, me.pub, retireDue, height).catch(() => { /* the next block tries again */ });
  }, [vault, me, visible, height, retireDue]);
}

/** How deep the completion must be before the T1 is retired (a reorg that undoes it is then out of reach). */
export const RETIRE_DEPTH = 10;

/**
 * After a completed refund: the key's final T1 stops blocking a new reserve once the reserve with the T1's NFT is gone
 * from the reserve contract, spent by this completion of that NFT, at least 10 blocks deep (journal.retireT1's rule:
 * the reserve fully refunded, seen on chain). Other reserve boxes at the key (anyone can plant one) do not block it.
 * It is retired with whether that reserve paid notes (round 9, A1: its last box's tree not empty; the completion's
 * meta.redeemed, or that box read from /v1 for a completion signed before round 9): then the journal keeps refusing a
 * new reserve of this key and denomination (N9).
 */
export async function retireReserveOf(
  vault: Pick<MainnetVault, "journal">, pub: string, done: Pick<JournalEntry, "kind" | "state" | "inclusionHeight" | "meta" | "inputs">, height: number,
  byNft: WalletNet["reserveByNft"] = (nft) => net().reserveByNft(nft),
  box: WalletNet["box"] = (id) => net().box(id),
): Promise<boolean> {
  // the completion names its reserve's denomination (meta.denom, absent = ERG): that denomination's T1 is retired
  const denom = typeof done.meta.denom === "string" && isWalletDenom(done.meta.denom) ? done.meta.denom : "erg";
  const t1 = await vault.journal.activeT1(pub, denom);
  const nft = t1?.inputs[0];
  if (!t1 || t1.state !== "final" || !nft) return false;
  if (done.kind !== "refund-end" || done.state !== "final" || done.meta.nft !== nft || depthAt(done.inclusionHeight, height) < RETIRE_DEPTH) return false;
  const left = await byNft(nft);
  if (!left.ok || (left.value !== null && (left.value.box.ergoTree === RESERVE_TREE_HEX || left.value.box.ergoTree === TOKEN_RESERVE_TREE_HEX))) return false;
  let redeemed = typeof done.meta.redeemed === "boolean" ? done.meta.redeemed : null;
  if (redeemed === null) {
    // the reserve box the completion spent: its tree tells whether anyone was paid from it
    const spent = done.inputs[0] ? await box(done.inputs[0]) : null;
    if (!spent?.ok || !hashesToId(spent.value.box) || spent.value.box.tokens[0]?.tokenId !== nft) return false;
    redeemed = !reserveTreeEmpty(spent.value.box);
  }
  await vault.journal.retireT1(t1.id, { redeemed });
  return true;
}

/** The reserve NFT of this key's own T1 (the token id is the T1's first input), or null when this browser has none. */
export function t1NftOf(entries: readonly JournalEntry[], pub: string, denom: Denomination = "erg"): string | null {
  return entries.find((e) => e.pub === pub && blocksNewT1In(e, denom))?.inputs[0] ?? null;
}

/** boxIdHolds, false for a box that cannot even be serialized (an answer missing a field). */
const hashesToId = (b: Parameters<typeof boxIdHolds>[0]): boolean => { try { return boxIdHolds(b); } catch { return false; } };

/** nft → the key whose P2PK held the box with that id (null: another tree). Per tab: a box never changes. */
const minters = new Map<string, string | null>();
/** nft → the transaction that spent the box with that id: the one that minted the NFT (minterOf learns it). */
const mintTxs = new Map<string, string>();
/** nft|denom → what the reserve's first box was (reserveRootOf). Per tab: a block's transaction never changes. */
const roots = new Map<string, RootCheck>();
const P2PK_TREE = /^0008cd(0[23][0-9a-f]{64})$/;

/**
 * Who minted a reserve NFT (re-review P1-1): a token id is the id of its minting transaction's first input, so the box
 * with that id (spent, still indexed by /v1) is the minter's. The key of its P2PK tree, null for any other tree,
 * undefined when /v1 has no such box (yet: the index may lag; not cached), or the read's problem. Its tree is believed
 * only when the box hashes to that id (wallet-t3): an answer that does not is a problem, not an answer.
 */
export async function minterOf(nft: string, box: WalletNet["box"] = (id, o) => net().box(id, o)): Promise<Result<string | null | undefined>> {
  if (minters.has(nft)) return { ok: true, value: minters.get(nft)! };
  const b = await box(nft, { priority: "user" });
  if (!b.ok) return b.problem.kind === "not-found" ? { ok: true, value: undefined } : b;
  if (!hashesToId(b.value.box)) return { ok: false, problem: localProblem("shape", "the box an NFT was minted from does not hash to its id") };
  const key = P2PK_TREE.exec(b.value.box.ergoTree)?.[1] ?? null;
  minters.set(nft, key);
  if (b.value.spentBy) mintTxs.set(nft, b.value.spentBy);
  return { ok: true, value: key };
}

/** Tests only: forget what minterOf and reserveRootOf learnt. */
export function forgetMinters(): void { minters.clear(); mintTxs.clear(); roots.clear(); }

/** What a reserve's first box was (round 9, A3): "clean" as a reserve must start (checkReserveRoot), or "unclean" and why. */
export type RootCheck = { k: "clean" } | { k: "unclean"; rule: ReserveRootRule; message: string };

/**
 * A3: the first box of a reserve, found by its NFT and checked by the wallet itself (checkReserveRoot): an NFT's id is
 * the id of its minting transaction's first input, so the transaction that spent the box with that id (minterOf's read,
 * or one more /v1 read) made the reserve's first box, its output holding the NFT. A reserve whose NFT was minted
 * elsewhere and put into the contract later has no such first box: "unclean" too (the wallet's T1 and the tracker's
 * template mint it into the reserve). null: /v1 does not show that transaction in a block yet (not remembered).
 */
export async function reserveRootOf(nft: string, denom: Denomination, n: Pick<WalletNet, "box" | "txOutputs"> = net(), o: NetOptions = { priority: "user" }): Promise<Result<RootCheck | null>> {
  const key = `${nft}|${denom}`;
  const hit = roots.get(key);
  if (hit) return { ok: true, value: hit };
  let tx = mintTxs.get(nft) ?? null;
  if (tx === null) {
    const b = await n.box(nft, o);
    if (!b.ok) return b.problem.kind === "not-found" ? { ok: true, value: null } : b;
    if (!hashesToId(b.value.box)) return { ok: false, problem: localProblem("shape", "the box an NFT was minted from does not hash to its id") };
    if (!b.value.spentBy) return { ok: true, value: null };
    tx = b.value.spentBy;
    mintTxs.set(nft, tx);
  }
  const outs = await n.txOutputs(tx, o);
  if (!outs.ok) return outs;
  if (outs.value === null) return { ok: true, value: null };
  const first = outs.value.find((b) => b.tokens.some((t) => t.tokenId === nft));
  if (!first) return { ok: false, problem: localProblem("shape", "the transaction that spent the NFT's box holds no box with that NFT") };
  const c = checkReserveRoot(first, denom);
  const v: RootCheck = c.ok ? { k: "clean" } : { k: "unclean", rule: c.rule, message: c.message };
  roots.set(key, v);
  return { ok: true, value: v };
}

/**
 * The reserves the tracker follows for a key, as reserve NFTs. The tracker names a reserve by its box id (its `nft` is
 * the tracker's own NFT, not the reserve's), so the reserve NFT is the token of that box, read from /v1: every box of
 * a reserve's chain holds the same NFT, so a box id the tracker has not updated yet still names it. Entries of
 * another tracker, and boxes that do not read as a reserve of that owner, are left out; each NFT is checked to be
 * minted by its owner (`genuine`, minterOf: the tracker can be made to name a planted box; null while /v1 does not
 * have the minting box yet). Given `txOutputs` (every screen's read; some tests leave it out), `genuine` also needs the
 * reserve's first box to have started as a reserve must (round 9, A3: reserveRootOf; an unclean one is not genuine, one
 * /v1 cannot show yet is null).
 */
export async function trackedRefs(list: readonly TrackedReserve[], box: WalletNet["box"] = (id, o) => net().box(id, o), txOutputs?: WalletNet["txOutputs"]): Promise<Result<TrackedRef[]>> {
  const out: TrackedRef[] = [];
  for (const r of list) {
    if (!boundToUs(r)) continue;
    const b = await box(r.box, { priority: "user" });
    if (!b.ok) return b;
    // read in the denomination the tracker lists it in (a token it does not know, or ours under another layout: skipped)
    const denom: Denomination = r.token === null ? "erg" : `token:${r.token}`;
    if (!isWalletDenom(denom)) continue;
    const rr = readReserve(b.value.box, denom);
    if (!rr.ok || rr.info.owner !== r.owner) continue;
    const m = await minterOf(rr.info.nft, box);
    if (!m.ok) return m;
    let genuine = m.value === undefined ? null : m.value === rr.info.owner;
    if (genuine === true && txOutputs) {
      const root = await reserveRootOf(rr.info.nft, denom, { box, txOutputs });
      if (!root.ok) return root;
      genuine = root.value === null ? null : root.value.k === "clean";
    }
    out.push({ box: r.box, owner: r.owner, nft: rr.info.nft, token: r.token, genuine });
  }
  return { ok: true, value: out };
}

/** Reserve boxes of the listing a T1 must not duplicate: whether one of them (in the order the /v1 listing gives them;
 *  the wallet does not sort it) holds an NFT this key minted ("mine"). Boxes minted elsewhere are planted and do not
 *  count. One whose minting box /v1 does not have yet may be this key's own (the index lags): "unchecked", with those
 *  boxes, which stops a T1 too (wallet-t3 LOW-4). At most MINTED_CHECK_MAX NFTs not known yet are looked up per call
 *  (one /v1 read each, remembered for the tab): boxes left after that, read as this key's reserves, are "incomplete"
 *  (round 9, BA-04: never "none" over boxes it did not check), which stops a T1 too; the next call goes on from there. */
export const MINTED_CHECK_MAX = 25;
export type MintedAmong = { k: "mine" } | { k: "unchecked"; boxes: string[] } | { k: "incomplete"; boxes: string[] } | { k: "none" };
export async function mintedAmong(boxes: readonly UnspentBox[], pub: string, box: WalletNet["box"] = (id, o) => net().box(id, o), denom: Denomination = "erg"): Promise<Result<MintedAmong>> {
  const seen = new Set<string>();
  const reads = new Set<string>();
  const unchecked: string[] = [];
  const left: string[] = [];
  for (const u of boxes) {
    if (seen.has(u.box.boxId)) continue;
    seen.add(u.box.boxId);
    const rr = readReserve(u.box, denom);
    if (!rr.ok || rr.info.owner !== pub) continue;
    // one /v1 read per NFT minterOf does not know yet, MINTED_CHECK_MAX of them per call; what it learnt stays for the
    // tab, so asking again later goes on past them (paging through a long list), and what is left now is not known
    if (!minters.has(rr.info.nft) && !reads.has(rr.info.nft)) {
      if (reads.size >= MINTED_CHECK_MAX) { left.push(u.box.boxId); continue; }
      reads.add(rr.info.nft);
    }
    const m = await minterOf(rr.info.nft, box);
    if (!m.ok) return m;
    if (m.value === pub) return { ok: true, value: { k: "mine" } };
    if (m.value === undefined) unchecked.push(u.box.boxId);
  }
  return { ok: true, value: unchecked.length > 0 ? { k: "unchecked", boxes: unchecked } : left.length > 0 ? { k: "incomplete", boxes: left } : { k: "none" } };
}

/** The tracker's reserves of a key as reserve NFTs (trackedRefs), read fresh. */
export async function trackedOf(pub: string, o?: NetOptions): Promise<Result<TrackedRef[]>> {
  const l = await net().reservesOf(pub, o ?? { priority: "user" });
  return l.ok ? trackedRefs(l.value, (id) => net().box(id, o ?? { priority: "user" }), (tx) => net().txOutputs(tx, o ?? { priority: "user" })) : l;
}

/**
 * The tracker's side of a new T1 for a key, from one read (wallet-t3 P2, trackedGate): every ERG reserve it lists for
 * the key blocks; those boxes are read for their NFT and who minted it (only when there are any), so that the screen
 * shows the key's own reserve as its own, one minted elsewhere (or not this key's reserve at all) as a reserve this
 * wallet cannot prove, and one /v1 cannot show yet (the box, or its minting box) as not checked yet. Entry by entry:
 * a box /v1 does not have does not hide the others (wallet-t3 LOW-3); a failed read is still the whole answer's.
 */
export async function trackedGateOf(pub: string, o?: NetOptions, n: Pick<WalletNet, "reservesOf" | "box"> & Partial<Pick<WalletNet, "txOutputs">> = net(), token: string | null = null): Promise<Result<TrackedGate<TrackedReserve>>> {
  const opts = o ?? { priority: "user" };
  const l = await n.reservesOf(pub, opts);
  if (!l.ok) return l;
  const erg = l.value.filter((r) => r.owner === pub && r.token === token);
  if (erg.length === 0) return { ok: true, value: { k: "none" } };
  const refs: TrackedRef[] = [];
  const outs = n.txOutputs;
  for (const r of erg) {
    const one = await trackedRefs([r], (id) => n.box(id, opts), outs ? (tx) => outs(tx, opts) : undefined);
    if (one.ok) refs.push(...one.value);
    else if (one.problem.kind === "not-found") refs.push({ box: r.box, owner: r.owner, nft: "", token, genuine: null });
    else return one;
  }
  return { ok: true, value: trackedGate(pub, erg, refs, token) };
}

/** What stops a new T1: the tracker's side (TrackedGate), or "chain", a reserve box at the key whose NFT this key
 *  minted that the tracker does not list yet (made on another device; money review P2-4), or "unchecked-chain", such
 *  boxes whose minting box /v1 does not have yet (they may be this key's own: wallet-t3 LOW-4), or "incomplete-chain"
 *  (round 9, BA-04): more look-alikes at THIS key than the wallet checks per call, so a missing reserve of this key is no
 *  proof (fail closed; the next call goes on past them). "none" with `partial`: the template-wide listing was longer
 *  than the wallet reads (RESERVE_PAGES): a warning only, it does not stop a T1. */
export type T1Gate = Exclude<TrackedGate<TrackedReserve>, { k: "none" }> | { k: "none"; partial?: true } | { k: "chain" } | { k: "unchecked-chain"; boxes: string[] } | { k: "incomplete-chain"; boxes: string[] };

/**
 * One rule for the reserve screen and its prepare() (wallet-t3 P2): any ERG reserve the tracker lists for the key,
 * proven or not (trackedGateOf); when it lists none, any reserve box at the key whose NFT this key minted (mintedAmong
 * over the listing: boxes it did not mint are planted and do not count). Only this key's own part fails closed: every
 * box at the key that was read must be checked ("incomplete-chain" otherwise; round 9, BA-04). The listing itself is
 * every reserve of the template (all keys; /v1 has no register filter: a register in a search body is HTTP 501), so
 * anyone can make it longer than the wallet reads for a fraction of an ERG; a listing cut short therefore does not
 * block every key on the site (review of round 9, item 2): it answers "none" with `partial`, which the screen shows as
 * a warning. The tracker's list (trackedGateOf, read in full) and its own 409 for a second reserve still stand.
 */
export async function t1GateOf(pub: string, o?: NetOptions, n: Pick<WalletNet, "reservesOf" | "box" | "reservesOnChain"> & Partial<Pick<WalletNet, "txOutputs">> = net(), token: string | null = null): Promise<Result<T1Gate>> {
  const opts = o ?? { priority: "user" };
  const denom: Denomination = token === null ? "erg" : `token:${token}`;
  const tracked = await trackedGateOf(pub, opts, n, token);
  if (!tracked.ok || tracked.value.k !== "none") return tracked;
  const onChain = await n.reservesOnChain(pub, token === null ? opts : { ...opts, denom });
  if (!onChain.ok) return onChain;
  const minted = await mintedAmong(onChain.value.boxes, pub, (id) => n.box(id, opts), denom);
  if (!minted.ok) return minted;
  const m = minted.value;
  if (m.k === "mine") return { ok: true, value: { k: "chain" } };
  if (m.k === "unchecked") return { ok: true, value: { k: "unchecked-chain", boxes: m.boxes } };
  if (m.k === "incomplete") return { ok: true, value: { k: "incomplete-chain", boxes: m.boxes } };
  return { ok: true, value: onChain.value.complete ? { k: "none" } : { k: "none", partial: true } };
}

/**
 * The key's own reserve now (review 2, P1; re-review P1-1/2): the tracker read fresh, the T1 from the journal
 * (trustedNft), the box that holds that NFT by an exact lookup, and the listing at the key only for the warning (a
 * failed or incomplete listing does not matter).
 */
export async function ownReserveNow(pub: string, entries: readonly JournalEntry[], denom: Denomination = "erg"): Promise<Result<OwnReserve>> {
  const token = tokenIdOf(denom);
  const tracked = await trackedOf(pub);
  const trusted = trustedNft({ owner: pub, t1Nft: t1NftOf(entries, pub, denom), tracked: tracked.ok ? tracked.value : null, token });
  if (!trusted.ok) return { ok: true, value: trusted };
  const held = await net().reserveByNft(trusted.nft, { priority: "user" });
  if (!held.ok) return held;
  const listing = await net().reservesOnChain(pub, { priority: "user", denom });
  return { ok: true, value: ownReserve({ owner: pub, trusted, held: held.value, listing: listing.ok ? listing.value : null, token }) };
}

/** Sends a signed T1, Withdraw, top-up or refund again: the exact stored bytes (write-ahead: markSending first). */
export async function resend(vault: MainnetVault, e: JournalEntry): Promise<Problem | null> {
  if (!REBROADCAST.has(e.kind)) return null;
  return (await broadcastEntry(vault, e)).problem;
}

/**
 * Broadcasts an entry's exact stored bytes (write-ahead: markSending first). A node refusal is kept as meta.nodeRefused,
 * which offers "Cancel" while nobody has the transaction (money review P2-1); an accepted broadcast clears it.
 */
export async function broadcastEntry(vault: MainnetVault, e: JournalEntry): Promise<{ entry: JournalEntry; problem: Problem | null }> {
  await vault.journal.markSending(e.id);
  const r = await net().broadcast(e.signedRaw);
  const cur = (await vault.journal.get(e.id)) ?? e;
  if (r.ok) return { entry: await vault.journal.update(e.id, { state: cur.state === "signed" ? "sent" : cur.state, error: null, meta: { nodeRefused: false } }), problem: null };
  const refused = r.problem.kind === "refused";
  return { entry: await vault.journal.update(e.id, { error: r.problem.reason || r.problem.kind, ...(refused ? { meta: { nodeRefused: true } } : {}) }), problem: r.problem };
}

// ─── the key's coins ────────────────────────────────────────────────────────────────────────────

/** Box ids an open journal entry of this key spends (coin selection skips them). */
export function inFlightOf(entries: readonly JournalEntry[], pub: string): Set<string> {
  const s = new Set<string>();
  for (const e of entries) if (e.pub === pub && isOpenState(e.state)) for (const id of e.inputs) s.add(id);
  return s;
}

/** The key's confirmed boxes, read once per block while a screen shows them. */
export function useUnspent(me: { address: string; tree: string } | null, height: number | null, enabled = true) {
  return useResource(me ? R.unspent(me.address, me.tree) : null, { height, enabled });
}
