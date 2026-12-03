# Round 9: wallet fixes (branch r9)

Branch `r9` from master `d8f535a`, two commits:
1. `40e82fc` "Wallet round 9: own N9 guard, reserve root check, storage rent, advisory fixes".
2. The review fixes (this report is committed with them): see «Review fixes» below.

Nothing was deployed or pushed.

## Checks

| | before (d8f535a) | after 40e82fc | after the review fixes |
| --- | --- | --- | --- |
| vitest (`scripts/check.sh test`) | 113 files, 1348 tests, all pass | 115 files, 1376 tests, all pass | 116 files, 1386 tests, all pass |
| tsc (`scripts/check.sh`) | not run before | passes | passes |
| build (`scripts/build.sh`) | — | passes | passes |
| CSP (`qa/csp-crawl.mjs … enforce`, local preview) | — | 0 violations, 0 page errors | 0 violations, 0 page errors (20 page loads) |

Both CSP crawls covered `/`, `/wallet/mainnet`, `…/reserve`, `…/redeem`, `…/receive`, `…/fund`, `…/withdraw`, `…/topup`, `/learn/api` and `/network`, each at 1771 and 390 px. The preview ran on :4977 with `/v1` and `/api/tracker` pointed at a dead local port (127.0.0.1:9), so there was no load on the live tracker or the API. It was stopped by its port PID. Without a key the wallet screens show the Start gate, so the new cards (rent, owe rows, reopen) were not drawn in the crawl. The diff adds no `style=`, `<style>` or `dangerouslySetInnerHTML`.

## Items

### 1. A1 / BA-05.1 / BA-04: the wallet's own N9 guard
- **Journal** (`src/mainnet/vault/journal.ts`, `errors.ts`): a new VaultError `reopen-blocked`. `record()` refuses a T1 for a key and denomination in two cases. One: an earlier T1 was retired with `meta.redeemed === true`, or a final refund-end has `redeemed === true` (`reopenBlockedBy`). Two: a STORE_META mark `reopen|pub|denom` exists. `markReopenBlocked()` sets the mark. Every tab and every reload see it, and only a full wipe drops it. `retireT1(id, { redeemed })` can never take `true` back. `reopenBlocked(pub, denom)` answers synchronously for the screens.
- **Refund** (`Refund.tsx`): refund-end meta records `redeemed = !reserveTreeEmpty(reserve box)`.
- **Retire** (`data.ts retireReserveOf`): takes `meta.redeemed`. A completion signed before round 9 has no such meta, so the spent reserve box (`inputs[0]`) is read from /v1: it must hash to its id and hold the NFT. If that read fails, nothing is retired in that block.
- **Reserve screen**: the tracker's 409 `reserve_reopen_blocked` now marks the journal. When the key is blocked, the screen shows a "this key cannot open a new reserve in this currency" card with a link to Settings, and the form is hidden. prepare() refuses too.
- **BA-04** (`data.ts`): `MINTED_CHECK_MAX` 10 → 25 unknown NFTs per call. Boxes past that are `incomplete`, never `none`. Known NFTs are free, so the next call goes on from where this one stopped. `t1GateOf` returns `incomplete-chain` when not all boxes at the key were checked; this fails closed with the message `mw.res.hasIncomplete`. (In 40e82fc a template-wide `complete: false` also failed closed; the review fix below makes it a note.) `RESERVE_PAGES` 4 → 10. `ownReserve` carries `othersComplete`, and the "other boxes" note says when the list was cut off.
- **Tests**: `journal.test.ts` (2 new), `vault.test.ts` (a wipe drops the mark), `watcher.test.ts` (retire with redeemed: 1 new; flood/incomplete: rewritten + 1 new), `net.test.ts`.

### 2. A3: the reserve's first box, checked by the wallet
- `tx/reserveaction.ts`: `reserveTreeEmpty()` and `checkReserveRoot()`. R5 must be exactly `EMPTY_RESERVE_R5`, and R7 must be absent or exactly `0500`. Rules `root-tree` and `root-refund`.
- `net/wallet.ts`: `txOutputs(txId)` (GET `/transactions/{id}`). Each output must hash to its id and name that transaction. It returns null while the transaction is not in a block.
- `data.ts`: `reserveRootOf(nft, denom)` takes the minting transaction (minterOf now remembers `spentBy`), reads its outputs and picks the box holding the NFT. The result is cached per tab. `trackedRefs` and `trackedGateOf` now count a reserve as `genuine` only when its first box is clean: unclean means false, unknown means null. Every real read passes `txOutputs`; old test fakes without it skip the check.
- `Redeem.tsx`: it stops on an unclean root (`mw.red.rootUnclean`) or an unknown one (`mw.red.rootUnknown`). Since the review fix this runs before `POST /redemption/build`, and again on the box the tracker built from.
- `chain/decode.ts assessExit`: optional `root` facts and a new reason `root-unclean` (tree/refund), with EN and RU text. `chain/model.ts` walks the lineage back to the creation box, for both seed and live boxes. In the snapshot no unspent reserve changes its verdict: the 3 reserves that started with a filled tree already fail an earlier structural check.
- **Tests**: `reserveaction.test.ts` (2 new; the live T1 output 0 is clean), `watcher.test.ts` (2 new), `net.test.ts` (txOutputs), `model.test.ts` (3 new).

### 3. Storage rent (BA-01.2, wider)
- `flows/rent.ts`: `STORAGE_PERIOD_BLOCKS = 1 051 200` and `STORAGE_FEE_FACTOR = 1 250 000`. I checked both offline against the class constants in `/root/.ergo/ergo-6.0.8.jar` (StorageFeeFactorDefault 1 250 000, max 2 500 000), without loading the node. Also `storageFeeOf` (an Int32 product, as the node computes it) and `boxRent()`, which returns bytes, fee, eligibleAt, blocksLeft, whole, short and due (far, soon within 1 year, now).
- `features/wallet/mainnet/rent.tsx`: `RentNote` and `BoxRentById`. They appear on the reserve card, on the ERG and token T1 reviews ("of the new reserve box") and on the top-up review. Tone (after the review fix): calm while the first charge is more than a year away; within a year, an alarm when the whole box is at stake and a policy note otherwise; an alarm once a charge is due. The note says that any move of the box restarts the 4 years.
- **Tests**: `flows/rent.test.ts` (new file, 5 tests).

### 4. BA-02 / BA-03
- **BA-02** (`Home.tsx`, `flows/watch.ts`): one row per watched denomination. A denomination with no note and no receipt is left out, as on Receive. A row that can be redeemed links to `#issuer=…&d=…`, and the «Redeem» key leads to the first redeemable pair (`firstRedeemable`, `redeemLinkOf`, `receiptIn`). The summary line stays ERG only.
- **BA-03** (`flows/redeem.ts redemptionInputIds`, `Redeem.tsx`): the journal keeps every input in order, including a token redemption's fee boxes. A mismatch with the boxes read from the chain throws.
- **Tests**: `flows.test.ts` (2 + 2 new).

### 5. A4: passphrase strength
- `vault/passphrase.ts`: a new passphrase now needs an estimate of at least `MIN_PASSPHRASE_BITS = 50` (issue `weak`). The estimate also detects a repeated block and has a longer list of common passwords. The rule applies only to `create` and `importHex`. Unlock and `restoreFromBackup` never check strength, so existing keys and backup files still open.
- `Start.tsx`: the meter says «Too easy to guess / Легко угадать».
- **Tests**: `parts.test.ts` (the emoji case now refused; 1 new test), `vault.test.ts`, and a new `passphrase-legacy.test.ts`: a key made under the old rule with `password1234` still unlocks and restores, but a new key with it is refused.

### 6. A6: recipient must be a curve point
- `chain/ours/client.ts parseKeyInput(input, onCurve?)`: a new reason `point`. The wallet passes `isPublicKeyHex` from Pay, Receive and seedflow. The check is injected so that the shell and tracker pages do not pull in the curve code; the tracker console stays pattern-only (it only reads). `vault/policy.ts notePolicy` refuses a recipient that is not a curve point.
- **Tests**: `ours.test.ts` (1 new), `policy.test.ts`, `seedflow.test.ts`.

### 7. API page and texts
- `content/trackerApi.ts`: `POST /tracker/signature` is marked closed at the public address since 3 Dec (the front answers 404). The intro now lists three open write routes. `content/clients.ts` adds the route to the refused group; `content.test.ts` is updated.
- The token-reserve hint on Fund and Receive (`mw.dn.fundTokens`) now appears only for tokens the tracker takes now (`servedTokens`, `FundTokensHint`). Today that is none, so the hint is hidden. Its old claim that the wallet cannot send tokens is gone, since token Withdraw exists. The Reserve and Top up screens already say «The tracker does not take {sym} reserves yet» from `/config/reserve-collateral`.
- **Tests**: `denom.test.ts` (1 new).

### 8. BA-06
- **06.1**: a "box spent twice" guard in `checkWithdraw`, `checkTokenWithdraw` and the redemption L1 (`box-ids`). T1 already had one. Tests in `p2pk.test.ts`, `tokenwithdraw.test.ts` and `redemption.test.ts`.
- **06.3**: ERG «All» and the prefill stop at the reserve minus pending minus 0.001 ERG once the issuer's listing is read (`ergRedeemMax`, new string `mw.red.keepBox`). Prepare never waits for the listing. The prefill follows the cap in ERG too. Test in `flows.test.ts`.
- **06.4**: Withdraw keeps the review on a wrong passphrase and shows the error under the field, as Top up does.
- **06.5**: `schnorr.ts signCore` wipes `secret32` in a `finally`. The signature vectors are unchanged, because the existing tests pass. There is no direct test: the buffer is internal.
- **06.6**: «You owe» rows show the newest total less what the pair redeemed (`owedOnNote`), from the tracker pair checked against our own signature. Until that is read, or past the first 10 rows, a row shows the signed total labelled as «signed total / подписанная сумма». Test in `flows.test.ts`.
- **Not done**: BA-06.3's "guarded URL-hash sync" part.

## Review fixes (second commit)

The independent review's verdict was "deploy after fixes". All six are done.

1. **RU «забрать»** (`strings.ts`): `mw.vault.reopen-blocked` and `mw.err.reopenBlocked` («по распискам уже забирали»); `mw.pay.to.point` («по расписке на него никто не сможет забрать»); `mw.red.rootUnclean` («Кошелёк из него не забирает»); `mw.home.oweRedeemed` («забрано {amount}»). Two more on the receiver's side: `mw.start.receiveOnly` («получать расписки и забирать по ним») and `mw.dn.redPending` on the Redeem screen («уже в пути»). The protocol noun «погашение» stays in the explanations, as in d8f535a. In EN, `mw.pay.to.point` now reads "no one could ever redeem a note to it", and `mw.dn.redPending` "is already on its way". The `point` reason has its own words where the Pay text read wrong: `mw.recv.addPoint` (Receive, adding a payer) and `mw.start.seedExpectPoint` (Start, the seed's expected address). Test: `review9.test.ts`.
2. **A template-wide incomplete listing no longer blocks** (`data.ts t1GateOf`). Only this key's own part fails closed, with `incomplete-chain` when `mintedAmong` says `incomplete`. A `complete: false` listing answers `{ k: "none", partial: true }`. The Reserve screen then shows a small note (`mw.res.partial`) beside the form, and prepare() goes on. The tracker's full list (`trackedGateOf`) and its own 409 still apply. **Server-side R4 filter: none.** I read the ErgoScan gateway's API contract (`/root/ergoscan/apps/gateway/src/lib/api-contract.ts`, read only): "a register, constant, or token list in the body stays HTTP 501". `byErgoTree` is exact on the tree, and the reserve tree does not contain the owner, which is in R4. So the wallet still reads the template listing and filters R4 itself. No load test was run. Tests in `watcher.test.ts`: the existing test now expects `none`/`partial` for `complete: false`; a flood at the key still stops it with a complete or an incomplete listing; and a new test, "501 foreign boxes, key's own part complete → not blocked", runs the real `/v1` reader (`createWalletNet`) over pages of ISSUER_A's reserve, 50 a page with `hasMore` always true. It makes 10 reads, gets `{ boxes: [], complete: false }` for another key, and the gate answers `none` with `partial`. `mw.res.hasIncomplete` no longer mentions "a long list". The `RESERVE_PAGES` comment and `tx/README.md` are updated.
3. **Rent note** (`rent.tsx`, strings): calm while `due === "far"`. The text leads with "≈ 4 years, if the box never moves" / «≈ 4 года, если бокс не двигать», then gives the block and the fee. `mw.rent.clock` starts with "Any move restarts the clock" / «Любое движение начинает отсчёт заново». `{short}` is rounded up to 0.01 ERG (`shortRounded`), so 0.583750001 ERG reads 0.59 ERG. When covering the fee needs more than the default cap of 1 ERG (today it always does: the fee is ≈ 1.18 ERG), a second sentence `mw.rent.coverCap` names the «I understand: up to 10 ERG» switch, using the switch's own label. Tests: `review9.test.ts`.
4. **Duplicate check**: `tokenwithdraw.ts` now has one "a box is spent twice" check.
5. **Redeem order** (`Redeem.tsx`): `rootRefused()` runs after the note check and before the build request. It takes the reserve's NFT from the issuer's tracker listing: it uses the polled `listed`, or reads it fresh if that is not loaded yet, then reads the box from /v1 (a box spent since still holds the NFT). An unclean or unknown root stops at the «note» step, without using up a build. If /v1 does not have that box, the check after the build still runs on the box the tracker built from; the result is cached per tab, so the same NFT is not read twice. Test: a source-order check in `review9.test.ts`.
6. **Home polling** (`Home.tsx`, `denom.tsx servedDenoms`): `HomeScreen` reads `R.collateral()` (every 5 min, the same shared resource as Fund and Receive). Owed rows (`OwedRow`) and owe rows (`OweRow`) read a token pair only while the tracker takes that token. That is none today, and none while the answer is unknown. A token row with a receipt then shows "checked on Receive"; without one it stays hidden, as before; an owe row shows the signed total. Tests: `denom.test.ts` (1 new), `review9.test.ts`.

Also done: **item 7, passphrase words** (`vault/passphrase.ts`). A common password now counts only as a whole word: a run of letters or digits, or a mixed run such as `trustno1`. It is worth one pick from the list, log2(2 × 59) ≈ 6.9 bits, instead of a 30 % cut. «Password12345!» is now refused (≈ 28 bits). «ergonomic chairs», «secretary of the lamp» and «administration desk» are no longer marked `common`. «summer holidays» is still refused at ≈ 49.7 bits: it is two dictionary words, and a word list guesses those in about 2^30 tries, so I left the floor alone. «summer holidays by the sea» passes. Tests: `parts.test.ts` (1 new). The earlier samples keep their verdicts.

## Texts (EN and RU, `src/features/wallet/mainnet/strings.ts` unless noted)
- New: `mw.vault.reopen-blocked`, `mw.res.hasIncomplete`, `mw.res.incompleteT`, `mw.res.incompleteN`, `mw.res.reopenT`, `mw.res.reopenHow`, `mw.res.reopenGo`, `mw.rent.T`, `mw.rent.freshT`, `mw.rent.fee`, `mw.rent.whole`, `mw.rent.wholeTok`, `mw.rent.now`, `mw.rent.cover`, `mw.rent.clock`, `mw.trust.othersPartial`, `mw.red.rootUnclean`, `mw.red.rootUnknown`, `mw.red.keepBox`, `mw.pass.weak`, `mw.pay.to.point`, `mw.home.oweSigned`, `mw.home.oweRedeemed`. In `features/tracker/strings.ts`: `tracker.m.key.err.point`. Review fixes: `mw.recv.addPoint`, `mw.start.seedExpectPoint`, `mw.res.partial`, `mw.rent.coverCap`.
- Changed: `mw.vault.weak-passphrase`, `mw.pass.help`, `mw.dn.fundTokens` (now with `{syms}`), the API page texts for `/tracker/signature`, `noPublicTracker` and the refused-redemption group text.
- `chain/decode.ts describeExit`: a new sentence for `root-unclean`.

## Open
- The reopen card points to Settings. Making a new key means: back up, wipe, create. There is no multi-key vault.
- A1 relies on this browser's journal and on the tracker's 409. A key restored into a fresh browser from a backup has no journal, so there only the tracker's 409 guards, and it re-marks the key on its first refusal.
- Rent warnings run on the live `STORAGE_FEE_FACTOR` default. If miners vote the factor up, the constant must change; the wallet does not read `/info`.
- `MINTED_CHECK_MAX` 25 per call is one /v1 read per unknown NFT. A flood of several hundred look-alikes needs several calls before the gate clears.
- BA-06.3 URL-hash sync was not done.
- **Review item 6**: the wallet's reopen guard misses a T1 that was retired before round 9. Such a T1 has no `meta.redeemed`, and the retire step that reads the spent reserve box only runs for retirements from now on. The tracker's 409 `reserve_reopen_blocked` covers that case, and its first refusal marks the journal.
- **Review item 7**: whole-word matching is done (above). The estimate is still a heuristic. It knows about 59 common passwords and no dictionary, so plain-word phrases are only as strong as their letters suggest. «summer holidays» stays refused on purpose.
- **Review item 10**: the explorer's `chain/decode.ts rootIssueOf` and the wallet's `checkReserveRoot` differ slightly. The explorer flags a first box whose tree is missing or not empty, or whose R7 decodes to a number other than 0. The wallet requires R5 to be exactly the `EMPTY_RESERVE_R5` bytes, and R7 to be absent or exactly `0500`. So the wallet refuses a few encodings the explorer accepts: an empty tree with other bytes, or another encoding of 0. Today both agree on every live reserve, and the reviewer checked the three live ones on chain. They should share one rule.
