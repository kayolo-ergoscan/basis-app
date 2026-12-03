// What one `POST /notes` answer comes to for the recorded note it sent (round 9b, review MUST-1). A definite refusal
// closes the entry as failed: before, a note sent again («Send the same note again») kept its "signed" state after a
// 4xx, so it stayed «sent without an answer», every later payment to that receiver stopped at it, and the only way on
// sent the same bytes into the same refusal. Now a new payment signs a new note: a new timestamp, the same cumulative
// total on top of what the tracker shows.
import { noteVerdict, storedIsEntry } from "@/mainnet/flows";
import type { Problem } from "@/mainnet/net";
import type { StoredNote } from "@/mainnet/tx";
import type { JournalEntry, MainnetJournal } from "@/mainnet/vault";

/** "sent": the tracker has it; "failed": closed, never sent again; "open": no clear answer, the same bytes may go again. */
export type NoteSettled = "sent" | "failed" | "open";

/**
 * Records what the answer to `POST /notes` (`problem`, null for a 2xx) means for entry `e`, marked sending right before.
 * `earlier`: the same bytes were sent before this attempt without an answer. One of those may have been taken, and
 * the tracker refuses a note it already holds when it comes again («Past timestamp»; a redemption of the pair waiting, a
 * cap or a reserve conflict are checked before that), so after a definite refusal the pair is read once (`pair`: its
 * stored note, null for none, "bad" when it cannot be read): exactly this note there means it was recorded; otherwise
 * the entry fails. When the pair cannot be read the entry stays open with the refusal as its error, and Pay offers to
 * send it again.
 */
export async function settleNoteAnswer(
  journal: Pick<MainnetJournal, "update">,
  e: JournalEntry,
  problem: Problem | null,
  o: { earlier: boolean; pair: () => Promise<StoredNote | null | "bad"> },
): Promise<NoteSettled> {
  const recorded = () => journal.update(e.id, { state: "sent", error: null, meta: { status: "local_only" } });
  const verdict = noteVerdict(problem);
  if (verdict === "sent" || problem === null) {
    await recorded();
    return "sent";
  }
  const why = problem.reason || problem.kind;
  if (verdict === "unknown") {
    await journal.update(e.id, { error: why });
    return "open";
  }
  if (o.earlier) {
    const n = await o.pair();
    if (n === "bad") {
      await journal.update(e.id, { error: why });
      return "open";
    }
    if (n !== null && storedIsEntry(n, e)) {
      await recorded();
      return "sent";
    }
  }
  await journal.update(e.id, { state: "failed", error: why });
  return "failed";
}
