export const READINGS: string[];
export const LINK: RegExp;
export function checkDigest(
  answer: unknown,
  batch: number[],
  // oxlint-disable-next-line typescript/no-explicit-any -- a digest item is the schema's own JSON.
): { items: any[]; unread: { number: number | null; reason: string }[] };
export function dateDigest<D extends { items: { number: number }[] }>(
  digest: D,
  read: { items: { number: number; actAt?: string }[] },
): Omit<D, "items"> & { items: (D["items"][number] & { actAt: string | null })[] };
