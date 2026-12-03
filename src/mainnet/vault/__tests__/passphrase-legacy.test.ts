// Round 9 (A4): the stricter rule for a new passphrase locks nobody out. A key made under the old rule (length only)
// with a passphrase the new rule refuses still unlocks in its browser and restores from its backup file; only a new key
// (or an import under a new passphrase) needs a passphrase the new rule accepts.
import { describe, expect, it, vi } from "vitest";
import { FakeBrowser } from "./fakes";
import { backUp, code, openTab, revealHex, settle } from "./helpers";

// the old rule while the key is made, the real one afterwards
const rule = vi.hoisted(() => ({ legacy: true }));
vi.mock("../passphrase", async (importOriginal) => {
  const real = await importOriginal<typeof import("../passphrase")>();
  return {
    ...real,
    checkPassphrase: (p: string) => {
      const c = real.checkPassphrase(p);
      return rule.legacy ? { ...c, ok: c.length >= 12 } : c;
    },
  };
});

const OLD = "password1234";

describe("a passphrase the round 9 rule refuses, from before it", () => {
  it("still unlocks the key it protects and restores its backup; a new key needs a stronger one", async () => {
    const { checkPassphrase } = await vi.importActual<typeof import("../passphrase")>("../passphrase");
    expect(checkPassphrase(OLD).ok).toBe(false);

    rule.legacy = true;
    const home = new FakeBrowser();
    const v = await openTab(home);
    await v.create(OLD);
    const json = await backUp(v, OLD);
    const secret = await revealHex(v, OLD);
    rule.legacy = false;

    v.lock();
    await settle();
    expect(v.getState().status).toBe("locked");
    await v.unlock(OLD);
    expect(v.getState().status).toBe("unlocked");

    const fresh = new FakeBrowser();
    const w = await openTab(fresh, "x");
    expect(await code(w.create(OLD))).toBe("weak-passphrase");
    await w.restoreFromBackup(json, OLD);
    expect(w.getState()).toMatchObject({ status: "unlocked", backedUp: true });
    expect(await revealHex(w, OLD)).toBe(secret);
    expect(await code(w.importHex(secret, OLD))).toBe("weak-passphrase");
    v.close();
    w.close();
  });
});
