/**
 * The most each script may weigh that the phone apps load as they connect or open a card or panel, in MB: about twice
 * what it weighed when its limit was set, so new pages and words fit and a script that takes in code or words it never
 * uses does not (docs/testing/phone-files.md, "A script's size limit"). The card catalog file has none: it holds every
 * message, by design.
 */
const LIMITS_MB = {
  "SettingsWords.generated.js": 5,
  "CardHost.generated.js": 2.5,
  "PanelHost.generated.js": 2,
} as const;

/** The script, or a refusal when it weighs more than its limit. */
export function withinPhoneScriptLimit(file: keyof typeof LIMITS_MB, script: string): string {
  const megabytes = Buffer.byteLength(script) / 1_000_000;
  if (megabytes > LIMITS_MB[file])
    throw new Error(
      `${file} weighs ${megabytes.toFixed(1)} MB, over its limit of ${LIMITS_MB[file]} MB, and a phone loads all of it. ` +
        "Find what its newest import brought in and keep that out; raise the limit in scripts/phone-script-limit.ts " +
        "only when the phone uses what was added (docs/testing/phone-files.md, \"A script's size limit\").",
    );
  return script;
}
