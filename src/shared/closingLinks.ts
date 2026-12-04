export type ClosingLink = { label: string; url: string };

export function closingLinksOf(value: unknown): ClosingLink[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((item) => {
    if (typeof item !== "object" || item === null || typeof item.label !== "string") return [];
    return [{ label: item.label, url: typeof item.url === "string" ? item.url : "" }];
  });
}
