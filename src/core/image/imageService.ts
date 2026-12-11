import type { FmUsage } from "@shared/events";
import {
  type ImageAccount,
  type ImageGenerationChoice,
  type ImageRefusal,
  imageAccountDraws,
  imageAccountsToTry,
  imageRefusal,
} from "@shared/imageGeneration";
import { answersOnCredits, type QuotaProviderView, type QuotaSnapshotView } from "@shared/quota";
import {
  type ImageBackground,
  type ImageFailure,
  type ImageOutcome,
  type ImageSize,
  runCodexImage,
} from "../pi/codexImage";
import { usageFromMessage } from "../pi/piEvents";
import { effectiveFromProvider } from "../quota/catalog";
import { LOCAL_MACHINE_ID, type SessionBinding, type SessionFactory } from "../session/session";
import type { ToolOutput } from "../session/tools";
import {
  MAX_REFERENCES,
  PATH_WORDS,
  pictureTarget,
  pngFacts,
  readReference,
  writeNewFile,
} from "./pictureFiles";

/**
 * A crewmate's `generate_image` call (docs/image-generation.md), run on the
 * crewmate's own computer: the switch and the accounts are read at the call,
 * only an account that may draw (`imageAccountDraws`) is ever bound, and the
 * picture is written as a new file in the working copy or task folder.
 */

export type GenerateImageInput = {
  prompt: string;
  path: string;
  references?: string[];
  size?: ImageSize;
  background?: ImageBackground;
};

/** Who asks: the crewmate's task and folders, and its own Codex account when it runs on one. */
export type ImageCaller = {
  taskId: string;
  cwd: string;
  /** The folders a picture may be read from or written to: its working copy and task folder. */
  roots: readonly string[];
  /** The crewmate's own Codex account, tried first when it may draw. */
  own?: string;
  /** The crewmate's own Codex model, used when it runs on its own account. */
  model?: { provider: string; id: string };
};

export type ImageServiceOptions = {
  /** The home's switch, read at each call (here, or `inf:work:image-choice` there). */
  choice(): ImageGenerationChoice | Promise<ImageGenerationChoice>;
  /** This computer's Codex accounts as they stand, read at each call. */
  accounts(): readonly ImageAccount[] | Promise<readonly ImageAccount[]>;
  /** The account bound on this computer; undefined when it cannot be. */
  bind(accountId: string): Promise<SessionBinding | undefined>;
  open: SessionFactory["open"] | undefined;
  /** The cheapest Codex model work may use, where the crewmate does not own the account. */
  model():
    | { provider: string; id: string }
    | undefined
    | Promise<{ provider: string; id: string } | undefined>;
  /** Books a picture's usage on the account it ran on, under the task (docs/usage.md). */
  recordUsage(input: {
    taskId: string;
    accountId: string;
    model: { provider: string; id: string };
    usage: FmUsage;
  }): void;
  run?: typeof runCodexImage;
};

/** The fixed words for why no account drew. */
// i18n-exempt: served to a crewmate model
const REFUSAL_WORDS: Record<ImageRefusal, string> = {
  off: "Image generation is off in Settings > Intelligence",
  none: "no Codex account is connected and on on this computer",
  free: "the Codex plan here is a Free plan, which makes no pictures",
  spent: "the Codex allowance is spent and Keep going on credits is off",
};

/** The fixed words for a failure the picture session met. */
// i18n-exempt: served to a crewmate model
const FAILURE_WORDS: Record<ImageFailure, string> = {
  refused: "OpenAI declined this prompt or its reference pictures; change them and try again",
  limited: "the Codex plan is limited for now; try again later",
  unsupported: "the Codex backend did not accept the picture request",
  plan: "the Codex plan does not include image generation",
  "no-picture": "Codex answered without making a picture",
  timeout: "the picture took longer than 5 minutes",
  stopped: "the call was stopped",
  failed: "the picture request failed",
};

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

const named = (path: string) => JSON.stringify(oneLine(path));

function failed(text: string): ToolOutput & { isError: true } {
  // i18n-exempt: served to a crewmate model
  return { text: `generate_image made nothing: ${text}.`, isError: true };
}

/** The picture's answer: where it went, its size and transparency, and the picture itself. */
function madeAnswer(
  shown: string,
  bytes: Buffer,
  picture: string,
): ToolOutput & { isError?: true } {
  const facts = pngFacts(bytes);
  // i18n-exempt: served to a crewmate model
  const size = facts ? `${facts.width} x ${facts.height} PNG` : "PNG";
  // i18n-exempt: served to a crewmate model
  const alpha = facts ? (facts.transparent ? ", with transparent pixels" : ", fully opaque") : "";
  return {
    // i18n-exempt: served to a crewmate model
    text: `generate_image made ${named(shown)}: ${size}${alpha}. Look at it before you use it; for a change, call again with it as a reference and a new path.`,
    images: [{ mimeType: "image/png", data: picture }],
  };
}

/** One call: never throws; nothing is sent when the call is refused. */
export async function generateImage(
  options: ImageServiceOptions,
  caller: ImageCaller,
  input: GenerateImageInput,
  signal?: AbortSignal,
): Promise<ToolOutput & { isError?: true }> {
  const prompt = input.prompt.trim();
  // i18n-exempt: served to a crewmate model
  if (!prompt) return failed("the prompt is empty");
  const references = input.references ?? [];
  if (references.length > MAX_REFERENCES)
    // i18n-exempt: served to a crewmate model
    return failed(`name at most ${MAX_REFERENCES} reference pictures`);
  const target = await pictureTarget(input.path, caller.cwd, caller.roots);
  if ("problem" in target) return failed(`${named(input.path)} ${PATH_WORDS[target.problem]}`);
  const images = [];
  for (const reference of references) {
    const read = await readReference(reference, caller.cwd, caller.roots);
    if ("problem" in read) return failed(`${named(reference)} ${PATH_WORDS[read.problem]}`);
    images.push(read.image);
  }
  const open = options.open;
  // i18n-exempt: served to a crewmate model
  if (!open) return failed("this computer cannot open a Codex session");
  const order = imageAccountsToTry(await options.choice(), await options.accounts(), caller.own);
  if (order.length === 0)
    return failed(REFUSAL_WORDS[imageRefusal(await options.choice(), await options.accounts())]);
  let last: ImageFailure | undefined;
  for (const candidate of order) {
    // The switch and the account are read again just before each request,
    // so a switch turned off or an allowance spent meanwhile stops it.
    const choice = await options.choice();
    const now = (await options.accounts()).find((account) => account.id === candidate.id);
    if (!now || !imageAccountDraws(choice, now)) continue;
    const binding = await options.bind(candidate.id).catch(() => undefined);
    if (binding?.backend !== "pi") continue;
    const model =
      candidate.id === caller.own && caller.model ? caller.model : await options.model();
    // i18n-exempt: served to a crewmate model
    if (!model) return failed("no Codex model is in use");
    const outcome: ImageOutcome = await (options.run ?? runCodexImage)(
      {
        open,
        runtime: binding.runtime,
        accountId: candidate.id,
        machine: LOCAL_MACHINE_ID,
        owner: caller.taskId,
        model,
      },
      {
        prompt,
        references: images,
        size: input.size ?? "auto",
        background: input.background ?? "auto",
      },
      signal,
    );
    const usage = outcome.usage ? usageFromMessage({ usage: outcome.usage }) : undefined;
    if (usage)
      options.recordUsage({ taskId: caller.taskId, accountId: candidate.id, model, usage });
    if (outcome.picture) {
      const bytes = Buffer.from(outcome.picture, "base64");
      if (!(await writeNewFile(target.path, bytes)))
        return failed(`${named(input.path)} ${PATH_WORDS.exists}`);
      return madeAnswer(input.path, bytes, outcome.picture);
    }
    last = outcome.failure;
    // Only a limit passes the call to the next account; any other failure is the picture's own.
    if (last !== "limited" || signal?.aborted) break;
  }
  return failed(last ? FAILURE_WORDS[last] : REFUSAL_WORDS.none);
}

/**
 * One computer's Codex accounts as `generate_image` reads them: each on or
 * off, its plan, whether its allowance is spent, and whether it keeps going
 * on credits, from the newest allowance reading this computer holds.
 */
export function imageAccountsOf(
  accounts: readonly {
    id: string;
    providerId: string;
    enabled: boolean;
    keepGoingOnCredits?: boolean;
  }[],
  quota: Pick<QuotaSnapshotView, "providers"> | null | undefined,
  now: number,
  providerId: string,
): ImageAccount[] {
  return accounts
    .filter((account) => account.providerId === providerId)
    .map((account) => {
      const row: QuotaProviderView | undefined = quota?.providers.find(
        (each) => each.accountId === account.id,
      );
      const remaining = effectiveFromProvider(row, now).effectivePercentRemaining;
      return {
        id: account.id,
        enabled: account.enabled,
        ...(row?.plan ? { plan: row.plan } : {}),
        spent: remaining !== undefined && remaining <= 0,
        onCredits: answersOnCredits(
          row && {
            ...row,
            keepGoingOnCredits: row.keepGoingOnCredits ?? account.keepGoingOnCredits === true,
          },
        ),
      };
    });
}
