/**
 * DSH-originated provider and model catalog for the `dsh` Pi provider.
 *
 * The routes come from a DSH runtime's own configuration dump
 * (`dsh --profile <p> --patch <p> --dump-config`), the same config its model
 * adapter reads: provider ids, their base URL/API shape, their declared
 * models, and the credential reference each provider names (`apiKeyEnv`). No
 * secret value is read: only whether the reference resolves in the
 * environment.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { hostEnv } from "../hostEnv";
import { dshSdkCommand } from "./dshBridge";

/** One DSH provider route as its configuration declares it. */
export type DshProviderConfig = {
  id: string;
  name?: string;
  api?: string;
  baseURL?: string;
  apiKeyEnv?: string;
  models: DshModelConfig[];
};

/** One model row of a DSH provider route. */
export type DshModelConfig = {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  input?: Array<"text" | "image">;
  reasoning?: boolean;
};

/** A DSH route plus the facts a Pi model entry needs. */
export type DshCatalogModel = DshModelConfig & {
  provider: string;
  api?: string;
  baseURL?: string;
  apiKeyEnv?: string;
};

// The DSH profile declares contextWindow/maxTokens for every model it
// offers; these fill the gaps the Pi model entry requires (a model the DSH
// config omitted either field). They rest on DSH's own model defaults, and
// a person's DSH config overrides them.
const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_MAX_TOKENS = 16_384;

type Cursor = { lines: string[]; index: number };

/** Indentation of a line (leading spaces only). */
function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

/** Advance past blank and comment lines. */
function skipBlank(cursor: Cursor): void {
  while (cursor.index < cursor.lines.length) {
    const trimmed = (cursor.lines[cursor.index] ?? "").trim();
    if (trimmed.length > 0 && !trimmed.startsWith("#")) return;
    cursor.index++;
  }
}

/** Parse one scalar YAML value (quotes stripped; !!js left as its text). */
function scalarValue(raw: string): string {
  const value = raw.trim();
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

/** Parse the `models:` list under a provider route. */
function parseModels(cursor: Cursor, modelsIndent: number): DshModelConfig[] {
  const models: DshModelConfig[] = [];
  let current: DshModelConfig | undefined;
  let fieldIndent = -1;
  while (cursor.index < cursor.lines.length) {
    skipBlank(cursor);
    const line = cursor.lines[cursor.index];
    if (line === undefined) break;
    const indent = indentOf(line);
    const trimmed = line.trim();
    if (indent <= modelsIndent && !trimmed.startsWith("- ")) break;
    if (trimmed.startsWith("- ")) {
      if (current?.id) models.push(current);
      current = { id: "" };
      fieldIndent = indent + 2;
      const rest = trimmed.slice(2);
      const match = /^([A-Za-z0-9_.-]+):\s*(.*)$/.exec(rest);
      if (match) assignModelField(current, match[1] as string, match[2] as string);
      cursor.index++;
      continue;
    }
    const match = /^([A-Za-z0-9_.-]+):\s*(.*)$/.exec(trimmed);
    if (match && current && indent >= fieldIndent) {
      const key = match[1] ?? "";
      const value = match[2] ?? "";
      if (key === "input" && value.trim() === "") {
        cursor.index++;
        const inputs: Array<"text" | "image"> = [];
        while (cursor.index < cursor.lines.length) {
          skipBlank(cursor);
          const item = cursor.lines[cursor.index];
          if (item === undefined) break;
          const itemIndent = indentOf(item);
          const itemTrimmed = item.trim();
          if (itemIndent <= indent || !itemTrimmed.startsWith("- ")) break;
          const modality = scalarValue(itemTrimmed.slice(2));
          if (modality === "text" || modality === "image") inputs.push(modality);
          cursor.index++;
        }
        current.input = inputs;
        continue;
      }
      assignModelField(current, key, value);
      cursor.index++;
      continue;
    }
    cursor.index++;
  }
  if (current?.id) models.push(current);
  return models;
}

function assignModelField(model: DshModelConfig, key: string, raw: string): void {
  const value = scalarValue(raw);
  if (key === "id") model.id = value;
  else if (key === "name") model.name = value;
  else if (key === "contextWindow") model.contextWindow = Number(value);
  else if (key === "maxTokens") model.maxTokens = Number(value);
  else if (key === "reasoning") model.reasoning = value === "true";
}

/** Parse the `providers:` map under the `llm-pi-ai` row. */
function parseProviders(cursor: Cursor, providersIndent: number): DshProviderConfig[] {
  const providers: DshProviderConfig[] = [];
  const base = providersIndent + 2;
  let current: DshProviderConfig | undefined;
  while (cursor.index < cursor.lines.length) {
    skipBlank(cursor);
    const line = cursor.lines[cursor.index];
    if (line === undefined) break;
    const indent = indentOf(line);
    const trimmed = line.trim();
    if (indent <= providersIndent) break;
    const match = /^([A-Za-z0-9_.-]+):\s*(.*)$/.exec(trimmed);
    if (indent === base && match) {
      if (current) providers.push(current);
      current = { id: match[1] as string, models: [] };
      cursor.index++;
      continue;
    }
    if (indent > base && current && match) {
      const key = match[1] ?? "";
      const value = match[2] ?? "";
      if (key === "models" && value.trim() === "") {
        cursor.index++;
        current.models = parseModels(cursor, indent);
        continue;
      }
      if (key === "displayName") current.name = scalarValue(value);
      else if (key === "api") current.api = scalarValue(value);
      else if (key === "baseURL") current.baseURL = scalarValue(value);
      else if (key === "apiKeyEnv") current.apiKeyEnv = scalarValue(value);
    }
    cursor.index++;
  }
  if (current) providers.push(current);
  return providers;
}

/**
 * Read the `llm-pi-ai` provider rows out of a DSH config dump.
 *
 * The dump is generated YAML, one field per line, so this walks indentation
 * and skips anything it does not recognize rather than guessing.
 */
export function parseDshConfigDump(dump: string): DshProviderConfig[] {
  const lines = dump.split("\n");
  const providers: DshProviderConfig[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    if (line.trim() !== "name: '@deepseek-ai/dsh-llm-pi-ai'") continue;
    const rowIndent = indentOf(line);
    const cursor: Cursor = { lines, index: index + 1 };
    while (cursor.index < lines.length) {
      const next = lines[cursor.index] ?? "";
      const nextIndent = indentOf(next);
      const trimmed = next.trim();
      if (trimmed === "providers:") {
        cursor.index++;
        providers.push(...parseProviders(cursor, nextIndent));
        continue;
      }
      if (nextIndent < rowIndent) break;
      cursor.index++;
    }
    index = Math.max(index, cursor.index - 1);
  }
  return providers;
}

const runFile = promisify(execFile);

/**
 * The `llm-pi-ai` provider rows of the DSH profile this app runs. The dump
 * runs off the main thread so a slow DSH start never freezes the app.
 */
export async function readDshProviders(
  env: NodeJS.ProcessEnv = process.env,
): Promise<DshProviderConfig[]> {
  const dump = await dumpDshConfig(env);
  return dump === undefined ? [] : parseDshConfigDump(dump);
}

/** The DSH profile's configuration dump (`--dump-config`), or undefined when it cannot run. */
async function dumpDshConfig(env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const { command, args } = await dshSdkCommand(env);
  try {
    const result = await runFile(command, [...args, "--dump-config"], {
      env: hostEnv(env),
      encoding: "utf8",
      timeout: 30_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    return result.stdout;
  } catch {
    return undefined;
  }
}

/**
 * The route a new DSH session runs on when none is chosen: the `provider`
 * and `model` of the profile's `agent-default-model` row, which is what a
 * session started in DeepSeek Harness itself runs on.
 */
export function parseDshDefaultModel(
  dump: string,
): { provider: string; model: string } | undefined {
  const lines = dump.split("\n");
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    if (line.trim() !== "name: '@deepseek-ai/dsh-agent-default-model'") continue;
    const rowIndent = indentOf(line);
    let provider: string | undefined;
    let model: string | undefined;
    for (let at = index + 1; at < lines.length; at++) {
      const next = lines[at] ?? "";
      // The next entry of the list (a row is `- id: ...` at its own indent).
      if (next.trimStart().startsWith("- ") && indentOf(next) <= rowIndent) break;
      const match = /^\s*(provider|model):\s*(.+)$/.exec(next);
      if (!match) continue;
      if (match[1] === "provider") provider = scalarValue(match[2] ?? "");
      else model = scalarValue(match[2] ?? "");
    }
    if (provider && model) return { provider, model };
  }
  return undefined;
}

/** The DSH profile's default model route, read from its own configuration. */
export async function readDshDefaultModel(
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ provider: string; model: string } | undefined> {
  const dump = await dumpDshConfig(env);
  return dump === undefined ? undefined : parseDshDefaultModel(dump);
}

/** Whether a provider's named credential reference resolves in the environment. */
export function dshProviderConfigured(
  provider: DshProviderConfig,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return provider.apiKeyEnv !== undefined && (env[provider.apiKeyEnv] ?? "").length > 0;
}

/** The routes the DSH profile serves, for the bridge's catalog seam. */
export async function dshCatalogRoutes(
  env: NodeJS.ProcessEnv = process.env,
): Promise<DshCatalogModel[]> {
  const models: DshCatalogModel[] = [];
  for (const provider of await readDshProviders(env)) {
    for (const model of provider.models) {
      models.push({
        ...model,
        provider: provider.id,
        ...(provider.api !== undefined ? { api: provider.api } : {}),
        ...(provider.baseURL !== undefined ? { baseURL: provider.baseURL } : {}),
        ...(provider.apiKeyEnv !== undefined ? { apiKeyEnv: provider.apiKeyEnv } : {}),
      });
    }
  }
  return models;
}

/** Turn the DSH routes into Pi model definitions for the `dsh` provider. */
export async function dshPiModels(env: NodeJS.ProcessEnv = process.env) {
  return (await dshCatalogRoutes(env)).map((model) => ({
    id: `${model.provider}/${model.id}`,
    name: model.name ?? model.id,
    api: "openai-completions" as const,
    baseUrl: "dsh://sdk",
    reasoning: model.reasoning ?? false,
    input: model.input ?? (["text"] as Array<"text" | "image">),
    contextWindow: model.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
    maxTokens: model.maxTokens ?? DEFAULT_MAX_TOKENS,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }));
}
