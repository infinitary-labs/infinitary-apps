/** Counts the turns of this process's event loop until it is stopped, for a test that says which work shares a turn. */
export function countTurns(): { now: () => number; stop: () => void } {
  let turn = 0;
  let counting = true;
  const next = () => {
    turn += 1;
    if (counting) setImmediate(next);
  };
  setImmediate(next);
  return {
    now: () => turn,
    stop: () => {
      counting = false;
    },
  };
}
