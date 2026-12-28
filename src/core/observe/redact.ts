import { KEY_FORMATS } from "../../shared/keyFormats.ts";
import {
  HIDDEN_PRIVATE_KEY,
  hideSpacedValues,
  NAMED_FORMS,
  SENSITIVE_NAMES,
  standsForNoValue,
} from "../../shared/namedValues.ts";

const SYSTEM_PROMPT_MARKERS = [
  "You are the first mate aboard Infinitary, the user's calm desktop first officer",
  "You are a crewmate: a background worker aboard Infinitary",
  "You are Firstmate 3000, the user's calm desktop first officer",
  "You are a crewmate: a background worker aboard Firstmate 3000",
];

const CREDENTIAL = "[redacted credential]";
// The issuer formats come from their one owner. The order matters: a label's
// pattern run before or after a format writes other words, and one run before
// the private key's takes only its BEGIN line, so no whole key is left to find
// and its body stays readable. The private key is the one format of many lines.
const API_KEY = "[redacted api key]";
const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [KEY_FORMATS.privateKey, HIDDEN_PRIVATE_KEY],
  [KEY_FORMATS.anthropic, API_KEY],
  [KEY_FORMATS.openai, API_KEY],
  [KEY_FORMATS.xai, API_KEY],
  [KEY_FORMATS.github, "[redacted token]"],
  [KEY_FORMATS.githubPat, "[redacted token]"],
  [KEY_FORMATS.gitlab, "[redacted token]"],
  [KEY_FORMATS.atlassian, "[redacted token]"],
  [NAMED_FORMS.header, CREDENTIAL],
  [NAMED_FORMS.bearer, "Bearer [redacted]"],
  [NAMED_FORMS.assignment, CREDENTIAL],
  [KEY_FORMATS.awsKeyId, API_KEY],
  [KEY_FORMATS.slack, "[redacted token]"],
  [KEY_FORMATS.googleClientSecret, API_KEY],
  [KEY_FORMATS.googleApiKey, API_KEY],
];

/**
 * Strip secrets and system prompts before anything Observe-shaped crosses
 * IPC. In-place replacements keep surrounding transcript readable.
 */
export function redactObserveText(text: string): string {
  if (!text) return text;
  for (const marker of SYSTEM_PROMPT_MARKERS) {
    if (text.includes(marker)) return "[system prompt redacted]";
  }
  let out = text;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return hideSpacedValues(out, CREDENTIAL);
}

/**
 * The same redaction, applied to every string ANYWHERE in a value: nested
 * objects, arrays, and object keys alike.
 *
 * The offline exporters compose their output out of joined strings (an
 * evidence line, a rationale, a tally key), so redacting each input on its
 * way in cannot be the whole story - a credential can be assembled by the
 * join itself. Running this over a finished record is what makes "no
 * credential survives in any output field" a property of the output rather
 * than a claim about every call site. Key order is preserved so a record
 * still round-trips through JSON unchanged apart from the redaction.
 */
export function redactDeep<T>(value: T): T {
  return redactUnknown(value, false) as T;
}

const SENSITIVE_KEYS: ReadonlySet<string> = new Set(SENSITIVE_NAMES.map((name) => name.normalized));

function isSensitiveKey(key: string): boolean {
  const normalized = key.replace(/[^a-z0-9]/gi, "").toLowerCase();
  if (SENSITIVE_KEYS.has(normalized)) return true;
  const finalSegment = key
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .at(-1);
  return SENSITIVE_NAMES.some((name) =>
    name.suffix ? normalized.endsWith(name.normalized) : finalSegment === name.normalized,
  );
}

function redactUnknown(value: unknown, sensitive: boolean): unknown {
  if (sensitive) return CREDENTIAL;
  if (typeof value === "string") return redactObserveText(value);
  if (Array.isArray(value))
    return value.map((entry, index) => {
      const before: unknown = value[index - 1];
      return typeof before === "string" &&
        NAMED_FORMS.wholeFlag.test(before) &&
        typeof entry === "string" &&
        !standsForNoValue(entry)
        ? CREDENTIAL
        : redactUnknown(entry, false);
    });
  if (value && typeof value === "object") {
    if (value instanceof Date) return value;
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      out[redactObserveText(key)] = redactUnknown(entry, sensitive || isSensitiveKey(key));
    }
    return out;
  }
  return value;
}
