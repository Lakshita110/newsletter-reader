/**
 * Her standing interests, as topics with match terms. Used two ways:
 * - The ranker prompt lists them and tags each candidate with the topics it
 *   matches, so the model doesn't have to infer them from a free-text prompt.
 * - Today's ordering (app/today/lib/queue) lifts matching stories a few
 *   hours and prefers them when filling the top 10.
 *
 * Deterministic keyword matching on purpose: free, instant, and easy to see
 * why something matched. The Settings prompt and the reads/skips history
 * (lib/reading-signals) still steer the ranker on top of this.
 *
 * Pure, with no server imports, so the client-side queue can use it.
 */
export type InterestTopic = { label: string; terms: RegExp[] };

export const INTEREST_TOPICS: InterestTopic[] = [
  {
    label: "AI & LLMs",
    terms: [
      /\bAI\b/,
      /\bLLMs?\b/i,
      /\blanguage models?\b/i,
      /\bfoundation models?\b/i,
      /\b(openai|anthropic|claude|gemini|chatgpt|gpt-?\d|llama|mistral|deepseek)\b/i,
      /\bpost-?training\b/i,
      /\bopen(-| )weights?\b/i,
    ],
  },
  {
    label: "ML infrastructure",
    terms: [
      /\bGPUs?\b/i,
      /\b(nvidia|tsmc|cuda|hbm)\b/i,
      /\binference\b/i,
      /\bdata ?cent(er|re)s?\b/i,
      /\b(chips?|semiconductors?)\b/i,
      /\bcompute\b/i,
      /\b(databricks|snowflake|kubernetes)\b/i,
      /\btraining (runs?|clusters?)\b/i,
    ],
  },
  {
    label: "Finance & valuation",
    terms: [
      /\bvaluations?\b/i,
      /\bIPOs?\b/,
      /\bearnings\b/i,
      /\bdamodaran\b/i,
      /\b(dcf|discounted cash flow|multiples?)\b/i,
      /\b(interest rates?|bond yields?|treasur(y|ies)|the fed|federal reserve)\b/i,
      /\b(private equity|venture capital|funding round|series [a-f])\b/i,
      /\b(stocks?|markets?) (fall|rise|rally|sell-?off|slump|surge)/i,
    ],
  },
  {
    label: "Agents & files",
    terms: [
      /\bagent(s|ic)?\b/i,
      /\bMCP\b/,
      /\bmodel context protocol\b/i,
      /\bfile ?systems?\b/i,
      /\b(unstructured data|object storage|document (parsing|processing)|retrieval)\b/i,
      /\bRAG\b/,
      /\b(lakehouse|delta lake|unity catalog)\b/i,
    ],
  },
];

/** The labels of her interest topics that `text` matches, in INTEREST_TOPICS order. */
export function matchInterests(text: string): string[] {
  return INTEREST_TOPICS.filter((topic) => topic.terms.some((term) => term.test(text))).map((topic) => topic.label);
}

/** One line for the ranker prompt. */
export function interestsPromptLine(): string {
  return `Her standing interests (candidates are tagged topics=...): ${INTEREST_TOPICS.map((t) => t.label).join(", ")}.`;
}
