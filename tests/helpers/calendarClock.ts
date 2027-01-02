export const TEST_TIME_ZONE = "UTC";
export const TEST_DATE = Date.UTC(2026, 11, 16, 12);

export function calendarClock(
  NativeDate: DateConstructor,
  elapsedTime: () => number,
  start = TEST_DATE,
) {
  const started = elapsedTime();
  const nativeNow = NativeDate.now;
  let realCalendar = false;
  const now = () => (realCalendar ? nativeNow() : start + Math.floor(elapsedTime() - started));
  function RunnerDate(...args: unknown[]) {
    if (!new.target) return new NativeDate(now()).toString();
    return Reflect.construct(NativeDate, args.length ? args : [now()], new.target);
  }
  Object.setPrototypeOf(RunnerDate, Object.getPrototypeOf(NativeDate));
  Object.defineProperties(RunnerDate, {
    ...Object.getOwnPropertyDescriptors(NativeDate),
    now: { configurable: true, writable: true, value: now },
  });
  const date = RunnerDate as unknown as DateConstructor;
  return {
    date,
    switchToRealCalendar() {
      const prior = realCalendar;
      realCalendar = true;
      return () => {
        realCalendar = prior;
      };
    },
  };
}

const clockKey = Symbol.for("infinitary.testCalendar");
const scope = globalThis as typeof globalThis & { [clockKey]?: ReturnType<typeof calendarClock> };

export function installTestCalendar(elapsedTime: () => number) {
  scope[clockKey] ??= calendarClock(Date, elapsedTime);
  return scope[clockKey];
}

export function currentTestCalendar() {
  return scope[clockKey];
}
