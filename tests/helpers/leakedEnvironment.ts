/**
 * The Claude agent SDK sets this one name when it is imported, which a test file does after the
 * snapshot; it is the SDK's own import-time default, not a test's mutation. No other name is exempt.
 */
export const SDK_IMPORT_TIME_ENVIRONMENT: ReadonlySet<string> = new Set([
  "NoDefaultCurrentDirectoryInExePath",
]);

/** The names whose value differs from the snapshot, other than the SDK's import-time one. Names only: values can be secrets. */
export function leakedEnvironment(before: NodeJS.ProcessEnv, now: NodeJS.ProcessEnv): string[] {
  const names = new Set([...Object.keys(before), ...Object.keys(now)]);
  return [...names].filter(
    (name) => !SDK_IMPORT_TIME_ENVIRONMENT.has(name) && now[name] !== before[name],
  );
}
