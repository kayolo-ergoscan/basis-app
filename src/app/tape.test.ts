// The shell's live tape (src/app/chrome.tsx) shows the sandbox's play payments, so it stays on the sandbox pages: under a
// key that holds real ERG, or on the front page, it reads as that page's own.
import { describe, expect, it } from "vitest";
import { tapeHidden } from "./chrome";

describe("live tape", () => {
  it("shows in the sandbox and its wallet only", () => {
    for (const p of ["/play", "/play/free", "/wallet", "/wallet/pay", "/wallet/mainnetx"]) expect(tapeHidden(p)).toBe(false);
    for (const p of ["/", "/help", "/about", "/network", "/tracker/mainnet", "/wallet/mainnet", "/wallet/mainnet/", "/wallet/mainnet/reserve"]) expect(tapeHidden(p)).toBe(true);
  });
});
