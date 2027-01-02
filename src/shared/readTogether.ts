/** How many items are read at once. One after another waits a turn per item. */
export const READ_AT_ONCE = 16;

/**
 * Runs `read` on each item, at most `limit` at a time, in the given order.
 * The limit defaults to `READ_AT_ONCE`. A caller that must stay under a file-open
 * bound passes its own. A slice at a time keeps that order without a shared counter.
 */
export async function readTogether<T, R>(
  items: readonly T[],
  read: (item: T) => Promise<R>,
  limit = READ_AT_ONCE,
): Promise<R[]> {
  const readAt: R[] = [];
  for (let start = 0; start < items.length; start += limit) {
    const slice = items.slice(start, start + limit);
    readAt.push(...(await Promise.all(slice.map(read))));
  }
  return readAt;
}
