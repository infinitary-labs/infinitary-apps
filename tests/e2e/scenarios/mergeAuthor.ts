/** Answer only the private continuation of the scripted author's current offer. */
export function mergeRecommendation(result: string | undefined, under = "project") {
  const text = result?.replaceAll('\\"', '"');
  const facts = text?.match(/"facts":"([a-f0-9]{64})"/)?.[1];
  // No direction this author is shown asks first.
  const shown = Object.keys(JSON.parse(text?.match(/"asks":(\{[^}]*\})/)?.[1] ?? "{}"));
  const asks = Object.fromEntries(shown.map((id) => [id, "no" as const]));
  return facts
    ? ({
        auto_merge: true,
        merge_source: { facts, under, max: "medium", review: "none", asks },
      } as const)
    : undefined;
}
