/**
 * Counts turns of a process that stays busy a few milliseconds each turn, the
 * shape that makes one-by-one reads miss a work-route answer.
 */
export function busyTurnsDuring(run: () => Promise<void>): Promise<number> {
  let turns = 0;
  let counting = false;
  let stop = false;
  const spin = () => {
    if (stop) return;
    if (counting) turns += 1;
    const until = performance.now() + 4;
    while (performance.now() < until) {
      // Occupies this turn, as the app's main process does between reads.
    }
    setImmediate(spin);
  };
  setImmediate(spin);
  return new Promise<void>((resolve) => setImmediate(resolve)).then(async () => {
    counting = true;
    try {
      await run();
    } finally {
      stop = true;
      counting = false;
    }
    return turns;
  });
}
