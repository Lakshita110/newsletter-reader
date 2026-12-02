import { describe, expect, it } from "vitest";
import { matchInterests } from "./interests";

describe("matchInterests", () => {
  it("tags the topics she cares about", () => {
    expect(matchInterests("Nvidia's Huang heads to Washington as GPU export rules tighten")).toEqual([
      "ML infrastructure",
    ]);
    expect(matchInterests("Anthropic ships agentic file search for Claude")).toEqual(["AI & LLMs", "Agents & files"]);
    expect(matchInterests("Damodaran: what the valuation of an AI lab assumes")).toEqual([
      "AI & LLMs",
      "Finance & valuation",
    ]);
  });

  it("leaves unrelated news untagged, and doesn't match 'ai' inside words", () => {
    expect(matchInterests("Vox party gains as Spain swings right")).toEqual([]);
    expect(matchInterests("Said the chair of the main committee")).toEqual([]);
  });
});
