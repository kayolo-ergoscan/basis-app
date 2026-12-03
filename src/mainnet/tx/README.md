# `src/mainnet/tx`: the mainnet transaction core

This module turns tracker answers and `/v1` boxes into checked bytes, and then into signed transactions. It covers design §1, §2.3, §3.1–3.5 and §8.4 (`/root/basis/qa/wallet-mainnet-design.md`).

It does **no network, no storage and no DOM.** The one exception is the dev-only `saveDevFixture` (see "Raw answers from the canary"). The UI layer does those things:
- fetches through the existing FIFO;
- keeps the key in the vault;
- shows the review screens.

Everything is pure TypeScript on the noble libraries the app already ships, plus `avl.wasm` for L2.

Import from `src/mainnet/tx` (the `index.ts` barrel). Inside the repo, use **relative imports**. The vite alias `@` points at the main tree (`/root/basis/app/src`), not at a worktree.

## Conventions

- **Hex is lowercase**, with no `0x`. Keys are 33-byte compressed (`02…`/`03…`); ids are 32 bytes.
- **Amounts are `bigint`** in nanoERG, everywhere. A parsed JSON number never passes through a JS `number`.
- **Box registers** are a dense list from R4: `registers[0]` is R4. Each is one serialized constant in hex. Use `register(box, "R5")` to read one by name.
- **Context extension**: `ExtensionEntry[]`, kept in the order the text had.
- **Checks never throw for a refusal.** They return `{ ok: false, rule, message }`. Show `message` as plain text and log `rule`. Builders and signers throw when called with impossible input.
- **Never re-stringify a tracker answer.** Never `JSON.parse` it for anything you send back. Use `parseJson`, which keeps key order, raw numbers and spans, and refuses duplicate keys, and echo the original text by span.

## Modules

| File | What |
| --- | --- |
| `json.ts` | Strict JSON with spans (`parseJson`, `rawText`, `replaceSpan`, `at`) and typed readers (`asU64`, `asHex`, …) that throw `ShapeError(path)` |
| `model.ts` | `ErgoBox`, `BoxCandidate`, `UnsignedTx`, `SignedTx`, plus the parsers for the three shapes. `boxFromV1` reads `/v1/boxes/{id}` and outputs. `inputBoxFromV1` reads `/v1` inputs: `index` there is the spending position, so it uses `outputIndex`/`outputTransactionId`. `txFromV1` reads a `/v1` transaction (no extension). `unsignedTxFromJson` reads the tracker's `unsigned_tx`. `nodeTxFromJson` reads node-shape partial or signed transactions. |
| `serialize.ts` | The node's bytes: `serializeBox`, `computeBoxId`, `boxIdHolds`, `bytesToSign`, `computeTxId`, `serializeSignedTx`, `outputBoxes`, `signedTxToNodeJson`, and the Scala `HashMap` extension order (`scalaHashMapOrder`, `nodeExtensionOrder`) |
| `address.ts` | A strict base58 address codec: `parseAddress` (throws `AddressError` with `reason`), `p2pkAddress`, `p2sAddress`, `addressOfTree`, `p2pkKeyOf`, `treeOfAddress` (mainnet P2PK/P2S only) |
| `constants.ts` | Appendix A, pinned: `RESERVE_TREE_HEX` (764 B), `FEE_TREE_HEX`, `TRACKER_NFT`, `TRACKER_PK`, `EMPTY_RESERVE_R5`, `R7_NO_REFUND`, `reserveAddress()`, the amount limits (D5), and the body caps |
| `provedlog.ts` | `proveDlog(message, secret32)` (hedged nonce, self-verified), `verifyDlog(pk, message, proof)`, `publicKeyOf(secret32)` |
| `messages.ts` | `noteMessage` (80 B), `buildRequestMessage` (131 B ERG, 198 B token), `signBasis`, `verifyBasis` (Basis Schnorr, not ProveDlog) |
| `redemption.ts` | Redemption: `parseStoredNote`, `checkNoteForRedemption`, `signedBuildRequest`, `parseBuildResponse`, **`checkRedemption` (L1)**, `signRedemption`, `spliceRedemptionProof`, `redemptionSubmitBody`, `parseSubmitResponse`, `TrackerRefusal` |
| `contract.ts` | **L2**: `loadContractAvl`, `checkRedemptionContract`, `checkReserveContract`, `checkReserveActionContract` |
| `reserveaction.ts` | The reserve's own actions (basis.es #1–#3): `readReserve`, `refundClock`, `buildTopUp`, `buildRefundStart`, `buildRefundComplete`, `checkReserveAction` (L1), `signReserveAction`, `verifyReserveAction`, `actionVar` |
| `p2pk.ts` | T1 and Withdraw: `selectCoins`, `planReserveCreation`, `parseReservePayload`, `checkReservePayload`, `buildReserveCreation`, `checkReserveCreation`, `buildWithdraw`, `checkWithdraw`, `signP2pkTransaction`, `verifyP2pkTransaction`, `P2PK_MAX_INPUTS` |
| `tokens.ts` | Token reserves (basis-token.es): `TOKEN_RESERVE_TREE_HEX`, `SIGUSD`, `RSADA`, `reserveTokenById`, the `Denomination` helpers |
| `tokenreserve.ts` | Token T1: `selectTokenCoins`, `checkTokenReservePayload`, `planTokenReserveCreation`, `buildTokenReserveCreation`, `checkTokenReserveCreation` |
| `tokenwithdraw.ts` | Token Withdraw: `buildTokenWithdraw`, `checkTokenWithdraw` (the plan is `planTokenWithdraw` in `flows/coins.ts`) |
| `devfixture.ts` | **Dev builds only.** `saveDevFixture(name, text)` saves a raw tracker answer to `/root/basis/qa/fixtures/` during the closed wallet canary (see "Raw answers from the canary"). `devFixtureHandler` is the dev server's half, wired in `vite.config.ts`. |
| `testkit.ts` | **Tests and UI fixtures only, never in production code.** `syntheticRedemption()`, `trackerBuildResponse()`, `trackerRefusal()`, `p2pkBox()`, `reserveBox()`, `secretBytes()` |
| `fixtures/` | Mainnet JSON, saved byte for byte (see `fixtures/chain.ts`), R3's rebuilt build answer (`fixtures/r3-build.ts`), and R3's dry-run `unsigned_tx` as the canary printed it (a shape fixture, not a span fixture) |

Secrets are always **32-byte `Uint8Array`s**. The vault hands them in, and nothing here keeps them.

## Redemption (design §3.2)

```ts
import * as tx from "../mainnet/tx";

// 1. GET /notes/issuer/{i}/recipient/{me}: the note must be committed and cover the amount; its signature is checked here.
const note = tx.checkNoteForRedemption(tx.parseStoredNote(text), { issuer, recipient: me, amount });
if (!note.ok) return show(note.rule, note.message);

// 2. GET /tracker/state, /tracker/pending-tx: wait while a commit is pending (UI side).
// 3. Sign the build request. request_timestamp = the server-aligned clock (±120 s), above the previous one.
const req = tx.signedBuildRequest(secret, { issuer, recipient: me, amount, issuerSignature: note.expect.issuerSignature, requestTimestamp });
// POST /redemption/build with req.body (a string; send it as is).

// 4. Read the answer: raw spans and parsed copies. Throws TrackerRefusal (success:false), JsonSyntaxError or ShapeError.
const build = tx.parseBuildResponse(answerText);

// 5. Re-read both boxes from the chain: GET /v1/boxes/{build.reserveBoxId} and /v1/boxes/{build.trackerBoxId}.
const chain = { inputs: [tx.boxFromV1(tx.parseJson(reserveText))], dataInputs: [tx.boxFromV1(tx.parseJson(trackerText))] };

// 6. L1, then L2.
const l1 = tx.checkRedemption(build, chain, { ...note.expect, currentTrackerBoxId, tipHeight });
if (!l1.ok) return show(l1.rule, l1.message);                 // nothing is signed
const l2 = tx.checkRedemptionContract(l1, chain, tipHeight + 1, await tx.loadContractAvl());
if (!l2.ok) return show(l2.rule, l2.message);                 // l2.eval feeds the contract X-ray (every check)

// 7. Hold to sign: ProveDlog over l1.bytesToSign, self-verified, spliced into the tracker's partial_tx text.
const signed = tx.signRedemption(l1, secret);

// 8. POST /redemption/submit. The body echoes unsigned_tx byte for byte; it throws above 64 KB.
const body = tx.redemptionSubmitBody(l1, signed);
const { txId } = tx.parseSubmitResponse(submitAnswerText);    // compare with signed.txId; a mismatch is a warning
```

**What L1 checks** (`L1Rule`, in this order; the first failure stops it):

| Rule | What it checks |
| --- | --- |
| `fee-paid-by` | The build says `"recipient"` |
| `fee-limit` | The fee is ≤ `maxFee`, by default 0.001 ERG |
| `payout` | amount − fee > 0 and ≥ 0.001 ERG. The build reports exactly that payout, to P2PK(recipient), with no change. |
| `box-ids` | The transaction names the boxes you read from the chain, and each one hashes to its id |
| `box-binaries` | The tracker's `input_box_binaries` and `data_box_binaries` equal those boxes byte for byte |
| `tracker-key` | The keys are well formed; the tracker key is not the recipient; the issuer is not the recipient |
| `tracker-box` | The only data input is `tracker_box_id` and is the current one (`currentTrackerBoxId`, if given). Token 0 is (NFT, 1). R4 = `07‖TRACKER_PK`. |
| `reserve-input` | There is exactly one input, the reserve, under the pinned tree. R4 = the issuer, R6 = `0e20‖NFT`, tokens = [(its NFT, 1)]. |
| `extension-order` | The raw key order is Scala's order, in both `unsigned_tx` and `partial_tx` |
| `extension-keys` | The keys are exactly {0…6, 8}, plus 7 when `is_first_redemption` is false |
| `extension-values` | #0 = `0200`. #1 = the recipient. #2 = the note's signature. #3 = the committed total (and `total_debt`). #4 = the timestamp. #5, #7 and #8 are each exactly one Coll[Byte]. |
| `tracker-signature` | #6 is 65 bytes and verifies under `TRACKER_PK` over the 80-byte note message |
| `outputs` | There are exactly 3 outputs |
| `reserve-output` | Output 0 keeps the tree, the tokens, R4 and R6. Its value is reserve − amount, ≥ 0.001 ERG. R5 is an AvlTree (flags 03, keyLength 32, no valueLength). R7 is equal (an absent R7 counts as 0, like the contract's `getOrElse(0L)`; the tracker writes R7). There are exactly 4 registers. |
| `payout-output` | Output 1 is `0008cd‖recipient` = payout, with no tokens and no registers |
| `fee-output` | Output 2 is the fee tree = fee, with no tokens and no registers |
| `creation-height` | No output is below its input. When `tipHeight` is given, every output is within tip − 15 … tip + 2. |
| `totals` | ERG in = ERG out. No token is minted or burned. The NFT sits only first in output 0. With this layout the output rules already imply all of this; it is kept as defense in depth. |
| `ids` | `partial_tx` is this transaction: one input, an empty proof, the same bytes to sign, the same id, the same output box ids |
| `malformed` | Something could not be read at all |

**L2** (`L2Rule`): the contract engine (`protocol/reserve.ts`) runs on the real transaction with the stock AVL+ verifier.
- **AVL proofs:**
  - #8 is checked against the tracker's R5;
  - #7 is checked against the reserve's own tree;
  - #5 must be an `insert` on a first redemption and an `insertOrUpdate` later, and it must give output 0's R5.
- **Signatures:** #2 and #6, read as the contract reads them.
- **Rule names:** a failure is named by the engine's check id (`trackerDebtCorrect`, `properRedemptionTree`, …). The adapter adds:
  - `adapter`: something cannot be mapped faithfully;
  - `verifier`: no stateless verifier;
  - `tree-params`: the output tree's flags or lengths changed, or the flags forbid the update;
  - `redeem-shape`;
  - `redeemed-total`: the contract's `newRedeemedTotal` must equal the build's `new_already_redeemed`, and the amount redeemed must equal the amount.
- **The replay that only L2 catches:** an `insert` on a key the reserve tree already holds. The tracker's vendored AVL would upsert it; the chain refuses it.
- **Backend:** `loadContractAvl()` loads `avl.wasm` once and never switches the sandbox's global backend.

**Signing:** `signRedemption` does these steps and throws on any failure:
1. derives the key's pk and refuses any key that is not the note's recipient;
2. proves `l1.bytesToSign`;
3. splices the proof into `partial_tx` at `inputs[0].spendingProof.proofBytes`, which must be `""` before;
4. re-reads the result;
5. checks that the bytes, the id and the proof are all as expected, and that nothing but the slot changed.

## T1: creating the reserve (design §2)

```ts
const plan = tx.planReserveCreation(unspentOwnerBoxes, owner, amount, fee, cap); // change 0 or ≥ 0.001 ERG
// POST /reserves/create { nft_id: plan.nftId, owner_pubkey: owner, erg_amount: plan.amount }
const payload = tx.parseReservePayload(answerText);
const p = tx.checkReservePayload(payload, { owner, amount: plan.amount, nftId: plan.nftId });
if (!p.ok) return show(p.rule, "The tracker's reserve template differs from the one this app knows. Nothing was signed.");
const t1 = tx.buildReserveCreation({ owner, inputs: plan.inputs, amount: plan.amount, fee: payload.fee, height: tip });
const c = tx.checkReserveCreation(t1, plan.inputs, { owner, amount: plan.amount, fee: payload.fee, height: tip, cap });
if (!c.ok) return show(c.rule, c.message);
const { txId, nodeJson } = tx.signP2pkTransaction(t1, plan.inputs, secret);  // throws above 16 KB
// journal(txId, nodeJson), then POST /api/tracker/node/transactions with nodeJson (D1)
```

- **Boxes:** pass confirmed, unspent boxes at P2PK(owner) from `/v1/boxes/unspent/byAddress/{addr}`. Every box is hashed against its id, and a box that does not hash makes selection throw.
- **Coin choice:** token-free boxes come first, largest first. Tokens always reach the change output.
- **Dust:** dust below 0.001 ERG is added to the reserve. When that would pass `cap`, the amount is lowered instead, so that the change is exactly 0.001 ERG; read the final `plan.amount`.
- **Output order:** `[reserve, change?, fee]` (design §2.2), and `checkReserveCreation` refuses any other layout. The tracker admits a reserve by its owner's P2PK input (`has_owner_p2pk_input`, basis_store `ergo_scanner.rs` at 6113b8d), not by the output order; confirmed 2026-11-22. Mainnet T1 was built by the canary as `[reserve, fee, change]`. Our builder reproduces T1's reserve box byte for byte, and gives T1's id in T1's order (`p2pk.test.ts`).
- **Amount limits (D5):** `cap` defaults to 1 ERG (`RESERVE_DEFAULT_CAP_NANOERG`). Pass up to `RESERVE_HARD_CAP_NANOERG` (10 ERG) only after the explicit "I understand". The floor is 0.1 ERG.

**Too many small boxes: offer "Combine small boxes".** Coin selection has no input limit, but the broadcast route takes at most 16 KB of node JSON (D1). Past that, `signP2pkTransaction` throws ("…broadcast limit: spend fewer boxes") before anything is journaled or sent. Do not show this as an error. Offer to combine small boxes with a Withdraw to the owner's own address, then make T1 from the combined box:
- **When:** offer it when `plan.inputs.length > P2PK_MAX_INPUTS`, which you know before calling the tracker, or when signing throws that error.
- **Batch size:** `P2PK_MAX_INPUTS` (50) inputs always fit, for T1 and for a Withdraw to a P2PK address, even with 15 token types in the change (`p2pk.test.ts`, at the largest values). A Withdraw to someone else that trips the guard gets the same offer.

```ts
const batch = smallTokenFreeBoxes.slice(0, tx.P2PK_MAX_INPUTS);
const sum = batch.reduce((a, b) => a + b.value, 0n);
const fee = tx.MINER_FEE_NANOERG;
const combine = tx.buildWithdraw({ owner, inputs: batch, to: tx.p2pkAddress(owner), amount: sum - fee, fee, height: tip });
// checkWithdraw → signP2pkTransaction → journal → broadcast, as for any Withdraw.
// After it confirms, re-read the unspent boxes and run planReserveCreation again.
```

- **Repeat** while the plan still needs more than `P2PK_MAX_INPUTS` boxes. Each round costs one miner fee; show that.
- **Token boxes** may join a batch. Their tokens stay in the change, which needs at least 0.001 ERG, so send `sum - fee - MIN_BOX_NANOERG`. The builder throws if there is no room for the change.

## Withdraw

`buildWithdraw({ owner, inputs, to, amount, fee, height })` gives `[destination, change?, fee]`. `checkWithdraw` checks it, then `signP2pkTransaction` signs it.
- **`to`:** a mainnet P2PK or P2S address. The reserve contract, the fee contract, P2SH and testnet addresses are refused.
- **Tokens** stay with the owner, in the change output.

A token Withdraw (SigUSD, rsADA): `buildTokenWithdraw({ owner, inputs, to, token, amount, ergValue, fee, height })` gives
`[destination, change?, fee]`; the destination holds 0.001 ERG (plus any ERG dust) and exactly `amount` of the token,
the change every other token and the rest of this one. `checkTokenWithdraw` checks it like `checkWithdraw`, with `to` a
mainnet P2PK only (both reserve contracts, the fee contract and scripts refused) and per token id in = out.

## Top-up and refund (basis.es actions 1, 2, 3)

The wallet builds these itself: the tracker takes no part. `readReserve(box)` first: the box id recomputed, the
pinned reserve tree (no legacy template), exactly one token (the reserve NFT, amount 1), R4 a key, R5 an AVL tree,
R6 our tracker's NFT, R7 a canonical Long ≥ 0 or absent. A box without R7 reads as R7 = 0, as the contract reads it
(`SELF.R7[Long].getOrElse(0L)`, l. 234) and the tracker does: a top-up keeps it without R7 (l. 443 compares
`getOrElse(0L)`), a refund start writes R7 (l. 454 reads `.get`), L2 (the engine) reads it the same way, and the
vault's guard does not look at R7. R8 and R9 may follow with any value: the contract reads them nowhere, so anyone's
top-up can add them to a reserve, even padding the box to exactly 4096 bytes (a grief that would otherwise lock the
owner out of the wallet). The wallet reads such a reserve, and its own top-up and refund start write R4–R7 only, which
drops them: basis.es l. 441–444 (top-up: selfPreserved, R5 equal, R7 `getOrElse(0L)` equal, +0.1 ERG) and l. 449–456
(start: selfPreserved, value, R5 equal, R7 ≥ HEIGHT, R7 was 0) never read R8 or R9, and keeping them could push the
new box past MaxBoxSize once R7 or the value's VLQ grows (the node rejects it every time). L2 leaves out an R8 or R9
of a type it does not model. Anything else is refused with its rule, before any plan.

| | #0 | Inputs | Outputs | Proof of the reserve input | Rules (L1) |
| --- | --- | --- | --- | --- | --- |
| Top-up | `020a` (10) | reserve, then the payer's P2PK boxes | reserve + amount (tree, tokens, R4–R7 byte-equal: R7 absent stays absent; R8–R9 dropped), change?, fee | empty: the contract asks for no signature | amount ≥ 0.1 ERG; never a reserve with R7 ≠ 0 (wallet policy, the contract allows it) |
| Refund start | `0214` (20) | reserve, then the owner's P2PK boxes (the fee) | reserve (value not lower, R4–R6 byte-equal, R7 = tip + 10, exactly these four), change?, fee | ProveDlog(owner) over `bytesToSign` | R7 = 0 before; the owner signs; dust under 0.001 ERG goes into the reserve |
| Refund completion | `021e` (30) | reserve only | P2PK(owner): value − fee with the NFT; fee | ProveDlog(owner) | R7 > 0 and the next block ≥ R7 + 43 200 |

- **Fee** exactly `MINER_FEE_NANOERG`, last output; change only to the signer's own address; creation height the
  tip; every input exactly once.
- **MaxBoxSize:** every L1 (top-up, refund start, completion, T1, withdrawal and its combine and cancel forms,
  redemption) refuses an output whose bytes (`serializeBox`, `outputSizes`) exceed 4096, rule `box-size`, in plain
  text before signing: the node would reject the transaction every time. In practice a change output carrying more
  than about 120 tokens of the wallet's boxes; the redemption's outputs cannot reach it past its other rules (one
  NFT, R4–R7 only), the rule is there all the same.
- **L2:** `checkReserveActionContract(tx, inputs, kind, signers, tip + 1, avl)` runs `evaluateReserveSpend` on the
  real transaction and also checks the action and the output index, and R5 byte-equal for a top-up and a refund
  start.
- **A refund cannot be undone.** #2 needs R7 = 0 ("one-shot", basis.es l. 449, 455); #0 and #1 keep R7 (l. 423,
  443); #3 destroys the box. No path sets R7 back to 0. Redemptions still work during the refund and after its
  deadline, until the completion (l. 56).
- The vault's `after` guard (`reserveActionPaysRight`) checks the signed outputs again: the reserve tree (R6 our
  tracker, R4 this key or the reviewed owner) or the owner's own address, then the fee.
- Which reserve is "yours" (`flows/reserveops.ts` `trustedNft`, `ownReserve`): the NFT of this wallet's T1 always;
  otherwise the one reserve the tracker follows for your key whose NFT your key minted (the box whose id is the NFT
  id sat at your P2PK: a token id is the id of its minting transaction's first input; `minterOf`, one GET per NFT,
  cached per tab, believed only when that box hashes to its id). The tracker can be made to name a planted box, so
  names that fail this are dropped; with a T1, the
  T1 NFT must be among the remaining ones. Nothing proven: refused in words ("unproven"). The reserve is the box an
  exact lookup by token finds (`reserveByNft`), checked: the reserve contract, R4 = your key, R6 = our tracker. The
  listing of reserve boxes at your key (anyone can flood it) only feeds the warning about other boxes and never
  blocks. Another key's reserve counts the same way (owner = its R4). The T1 is retired once that NFT has left the
  reserve contract by a completion 10 blocks deep, whatever else sits at the key.
- When a T1 is refused (`features/wallet/mainnet/data.ts` `t1GateOf`, one rule for the reserve screen and its
  prepare()): any ERG reserve the tracker lists for your key, proven or not, since the tracker keeps one per key and
  would quarantine a second (one minted elsewhere, or not your key's reserve at all, is shown as "a reserve under your
  key that this wallet cannot prove", never as yours; one /v1 cannot show yet, the box or its minting box, as "cannot
  check this reserve yet", calmly, entry by entry); when it lists none, a reserve box at your key whose NFT your key
  minted, or whose minting box /v1 does not have yet (it may be yours: "cannot check yet" again; the listing, best
  effort: boxes minted elsewhere do not count; boxes at your key past what one call checks stop it until a later call
  has checked them (round 9, BA-04); a listing of all keys' reserves cut short only adds a note, since anyone can
  lengthen it).
- A refund start can be mined only at a height ≤ its R7 (`R7 >= HEIGHT`): once the tip reaches R7 and it is in no
  block, the watcher marks it failed (`flows/track.ts` `refundStartExpired`), and it no longer blocks anything.
- L2 maps the reserve-tree boxes, the outputs and the data inputs strictly; the registers of the payer's other inputs
  are opaque to it (basis.es never reads them).

## Raw answers from the canary (dev only)

The span tests (`json.test.ts`, the splice in `redemption.test.ts`) run on answers that `testkit.ts` rebuilds from the chain. `fixtures/r3-dryrun-unsigned-tx.txt` is the tracker's own `unsigned_tx` from R3's dry run. It has real field names, order and values, but it was pretty-printed by the canary, so it is a **shape fixture, not a raw-span fixture** (`dryrun.test.ts`). The first raw answer will come from the closed wallet canary run, through this hook.

1. **Start the dev server with the hook:** `BASIS_DEV_FIXTURES=1 npx vite`. It listens on 127.0.0.1 only. Open it on this machine or through an SSH tunnel, not through a public name.
2. **Save the answer** right after reading it, before parsing it:

   ```ts
   const text = await res.text();
   void tx.saveDevFixture(`wallet-canary-redemption-build-${Date.now()}.json`, text);
   const build = tx.parseBuildResponse(text);
   ```

   Save other answers (`/reserves/create`, `/redemption/submit`) the same way, each under its own name.

The rules:
- **Production never posts.** `saveDevFixture` returns `"off"` in every `vite build`, because `import.meta.env.DEV` is false there. It never throws and never blocks the flow. It returns `"saved"`, `"exists"`, `"off"` or `"failed"`.
- **The server half runs only in dev.** It is the `basis-dev-fixtures` plugin in `vite.config.ts`, active only for `vite` serve with `BASIS_DEV_FIXTURES=1`, never in a build, a preview or vitest.
- **New files only.** If the name exists, the result is `"exists"` and the file stays as it was. Names use lowercase letters, digits and hyphens, then `.json` or `.txt`. At most 256 KB.
- **Same machine only.** The server accepts a POST only if it carries the `x-basis-dev-fixture` header and comes from a same-machine origin: `http://127.0.0.1`, `localhost` or `[::1]`, any port.
- **Tracker answers only.** They are public chain data. Never save anything from the vault.

Once a build answer is saved, it becomes the raw-span golden. Test it for:
- the span round-trip;
- the tracker's fingerprint, SHA-256 of the `unsigned_tx` span;
- L1 and L2;
- the splice of the submitted proof.

## Errors to expect

| Error | Source | What it means |
| --- | --- | --- |
| `TrackerRefusal` | `envelopeData`, `parse*` | `{success:false}`. `reason` is cut to 300 characters; show it as plain text. |
| `JsonSyntaxError(offset)` | `parseJson` | Not strict JSON, a duplicate key, or trailing data |
| `ShapeError(path)` | the readers | A missing field, wrong type, bad hex, or a value out of range |
| `AddressError(reason)` | `address.ts` | `format`, `checksum`, `prefix`, `network`, `key` or `type` |

## Tests (`scripts/check.sh test src/mainnet`)

- **`serialize.test.ts`:**
  - T1, R1, R2 and R3: the id recomputed from `/v1` (plus the reserve extension, which `/v1` does not carry) equals the chain's, and so does the signed size;
  - every box id;
  - Scala order against the chain;
  - ascending order gives another id.
- **`provedlog.test.ts`:** our verifier accepts the on-chain proofs: the T1 owner, the receiver on R1–R3, and the tracker's fee inputs of R1–R2. It also covers the Fiat–Shamir preimage, sign/verify and tamper cases.
- **`messages.test.ts`:**
  - the `basis_core` worked examples: the 80-byte note, the 131-byte and 198-byte build requests, and the debt keys;
  - R3 #2 and #6 verify on mainnet.
- **`json.test.ts`:** spans round-trip byte for byte on every fixture, plus the strictness cases.
- **`redemption.test.ts`:**
  - L1 passes on R3, and the chain's R3 proof covers our `bytesToSign`;
  - splicing that proof rebuilds R3 byte for byte;
  - there are 43 mutations, each failing exactly its rule;
  - signing uses a synthetic key;
  - the submit body and the build request.
- **`contract.test.ts`:**
  - L2 passes on R1, R2 and R3 with the proofs verified;
  - the replay (R2 without #7) fails;
  - tampered copies fail.
- **`p2pk.test.ts`:** the T1 payload (13 mutations), T1 against the chain, the T1 checks, dust and the cap, tokens, Withdraw, the 16 KB guard, and `P2PK_MAX_INPUTS` inputs fitting under it.
- **`dryrun.test.ts`:** the tracker's own `unsigned_tx` (R3's dry run):
  - it reads with our parser: one input, one data input, outputs 550000000 / 99000000 / 1000000, keys in Scala order 0,5,1,6,2,7,3,8,4;
  - without whitespace, it equals the test kit's text byte for byte: field names, order and number format;
  - it is R3 except for #6, the tracker's signature, which has a fresh nonce on every build;
  - wrapped in a build answer, it passes L1 and L2.
- **`reserveaction.test.ts`:** top-up, refund start and completion on the real R3 reserve box: L1 and L2 accepted, signing and the node JSON (`"proofBytes":""` and `{"0":"020a"}` for a top-up), 31 L1 mutations, the contract refusing the wrong height, a missing owner, a second start and an early completion one block before R7 + 43 200.
- **`devfixture.test.ts`:** both halves of the canary hook: names, sizes, the header, the origin, and no overwrite.

**Beyond the design, confirmed 2026-11-22:**
- the creation-height window;
- the `recipient_address` check;
- L2's whole-tree and total cross-checks;
- dust at the cap lowers the amount.

For UI work without the network, `syntheticRedemption({ first })` gives a build that passes L1, with known keys (secrets 2, 3 and 5), and `parts` you can mutate. Its AVL proofs are placeholders, so L2 refuses it. For a build that passes both L1 and L2, use `fixtures/r3-build.ts`; it cannot be signed, because the receiver key is not here.
`syntheticTokenRedemption({ tokenId, avl, prior })` with the stock backend (`loadContractAvl()`) builds real trees and
proofs the tracker's way and passes L2 (`tokenredemption.l2.test.ts`); without `avl` its proofs are placeholders.
