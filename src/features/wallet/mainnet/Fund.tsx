// /wallet/mainnet/fund — the key's own address, its QR and the deposit watcher (design §5, B): /v1 mempool by address
// every 20 s and the unspent boxes once per new block, only while this screen is visible. Money here is the key's,
// not a reserve yet: creating the reserve is the next step.
import { useMemo, useState } from "react";
import { useT } from "@/app/lang";
import { AmountInput, CopyButton, Field, Key, int } from "@/ui";
import { MINER_FEE_NANOERG, RESERVE_DEFAULT_CAP_NANOERG, RESERVE_MIN_NANOERG } from "@/mainnet/tx";
import { balanceOf, ergInput, parseErg, spendable } from "@/mainnet/flows";
import { mempoolInflow } from "@/mainnet/net";
import { QrCode } from "../lib/qr";
import { blocksNewT1In } from "@/mainnet/vault";
import { useMw } from "./ctx";
import { R, inFlightOf, useResource, useUnspent } from "./data";
import { ChainLink, Erg, Flow, ProblemText, Track, ergText } from "./ui";
import { Gate } from "./gate";
import { FundTokensHint } from "./denom";

/** The fee allowance the Fund screen asks for on top of the reserve (design §6.7: "T1: 0.0011 ERG"). */
export const T1_FEE_ALLOWANCE = 1_100_000n;

export function FundScreen() {
  const t = useT();
  const { vault, state, me, height, entries } = useMw();
  const [amountText, setAmountText] = useState(() => ergInput(RESERVE_DEFAULT_CAP_NANOERG / 2n));
  const un = useUnspent(me, height, state.backedUp);
  const mem = useResource(me ? R.mempool(me.address) : null, { everyMs: 20_000, enabled: state.backedUp && !!me });
  const usable = useMemo(() => (me && un.value ? spendable(un.value.boxes, inFlightOf(entries, me.pub), mem.value ?? []) : []), [me, un.value, mem.value, entries]);
  const bal = un.value ? balanceOf(un.value.boxes, usable) : null;
  const incoming = useMemo(() => (me && mem.value ? mem.value.filter((tx) => mempoolInflow(tx, me.tree, me.address) > 0n && !tx.spends.some((id) => un.value?.boxes.some((u) => u.box.boxId === id))) : []), [me, mem.value, un.value]);
  const amount = parseErg(amountText);
  const need = amount !== null ? amount + T1_FEE_ALLOWANCE : null;
  const have = bal?.free ?? 0n;
  const missing = need !== null && need > have ? need - have : 0n;
  const ready = need !== null && have >= need;
  const lastHeight = un.value?.boxes.reduce((m, u) => Math.max(m, u.height ?? 0), 0) ?? 0;

  // the sum for a deposit is asked only of a key that has none yet (the wallet's own answer, nothing read for it)
  const gate = useResource(me ? R.trackedGate(me.pub) : null, { enabled: false }).value;
  const making = !!me && entries.some((e) => e.pub === me.pub && blocksNewT1In(e, "erg"));
  const plan = !making && gate?.k !== "own";
  const problem = un.problem ?? mem.problem;
  const status = incoming[0] ? <>{t("mw.p3.fund.seen")} <ChainLink kind="tx" id={incoming[0].id} /></>
    : have > 0n ? (lastHeight ? t("mw.p3.fund.here", { h: int(lastHeight) }) : null) : bal ? t("mw.p3.fund.wait") : t("mw.top.loading");

  const now = (
    <section className="pw-sum" aria-live="polite">
      <h2>{t("mw.p3.fund.now")}</h2>
      <div className="pw-big">{bal ? <Erg nano={bal.nano} /> : <span aria-hidden="true">—</span>}</div>
      {status && <p>{status}</p>}
      {bal && bal.tokenBoxes > 0 && <p>{t("mw.fund.tokens", { n: bal.tokenBoxes })}</p>}
      {bal && bal.inFlight > 0 && <p>{t("mw.fund.inFlight", { n: bal.inFlight })}</p>}
      {un.value && !un.value.complete && <p>{t("mw.fund.partial")}</p>}
      {problem && <p className="warn"><ProblemText p={problem} what="read" /></p>}
      {plan && ready && <Key variant="primary" size="lg" to="/wallet/mainnet/reserve" block icon="coin">{t("mw.fund.toReserve")}</Key>}
    </section>
  );

  return (
    <Gate vault={vault} state={state}>
      {me && (
        <Flow
          title={t("mw.fund.h")}
          lede={t("mw.fund.lede")}
          top={plan && <Track road="pay" at={0} />}
          side={(
            <>
              {have === 0n && now}
              {plan && (
                <section>
                  <h2>{t("mw.fund.planT")}</h2>
                  <Field label={t("mw.fund.amount")} help={t("mw.fund.amountHelp", { min: ergText(RESERVE_MIN_NANOERG), max: ergText(RESERVE_DEFAULT_CAP_NANOERG) })}
                    error={amountText && amount === null ? t("mw.amount.bad") : undefined}>
                    <AmountInput value={amountText} onChange={setAmountText} />
                  </Field>
                  {need !== null && missing === 0n && <p>{t("mw.fund.enough")}</p>}
                  {need !== null && missing > 0n && (
                    <p>{t("mw.fund.send")} <b><Erg nano={missing} /></b>: {t("mw.fund.sendWhy", { fee: ergText(T1_FEE_ALLOWANCE), miner: ergText(MINER_FEE_NANOERG) })}.</p>
                  )}
                  <p className="pw-help">{t("mw.fund.notReserveB")}</p>
                </section>
              )}
            </>
          )}
        >
          {/* money is here: what to do with it comes before the way to send more */}
          {have > 0n && now}
          <div className="pw-qr">
            <div className="mw-qr"><QrCode text={me.address} size={232} label={t("mw.fund.qr")} /></div>
          </div>
          <div className="mw-form">
            <div className="mono mw-break mw-addr">{me.address}</div>
            <div><CopyButton value={me.address} label={t("mw.fund.copy")} /></div>
          </div>
          <ul className="pw-notes">
            <li>{t("mw.warn.small")}</li>
            <li>{t("mw.fund.own")}</li>
          </ul>
          <FundTokensHint />
        </Flow>
      )}
    </Gate>
  );
}
