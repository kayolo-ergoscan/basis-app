import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { LastAnswer } from "./ui";

describe("the last answer about a sent transaction", () => {
  it("never shows a bare code word", () => {
    for (const e of ["network", "timeout"]) expect(renderToStaticMarkup(<LastAnswer error={e} />)).not.toContain(`<q>${e}</q>`);
  });
  it("quotes what a server said", () => {
    expect(renderToStaticMarkup(<LastAnswer error="the build is unknown" />)).toContain("<q>the build is unknown</q>");
  });
});
