import { z } from "zod";
import {
  backupAnswerSchema,
  backupAttachSchema,
  backupInstallsAskSchema,
  backupInstallsSchema,
  backupRepositoriesSchema,
  backupRestoreSchema,
  backupViewSchema,
} from "../backup";
import type { ChannelDeclaration } from "./common";

/**
 * The panels backup (docs/personal-panels.md, "Backing up your panels"):
 * kept at the home, so a window on any computer attaches and restores the
 * panels workspace of the first mate it is joined to.
 */
export const backupChannels = {
  "inf:backup:view": {
    effect: "read",
    surface: "core",
    reach: "views",
    request: z.tuple([]),
    response: backupViewSchema,
  },
  // The repositories the app's GitHub sign-in can push to, for a window to offer.
  "inf:backup:repositories": {
    effect: "read",
    surface: "core",
    reach: "views",
    request: z.tuple([]),
    response: backupRepositoriesSchema,
  },
  // Reads the installs a repository holds; nothing is written anywhere.
  "inf:backup:installs": {
    effect: "read",
    surface: "core",
    reach: "views",
    request: z.tuple([backupInstallsAskSchema]),
    response: backupInstallsSchema,
  },
  // The captain's Attach: the first thing that lets a panel leave this computer.
  "inf:backup:attach": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([backupAttachSchema]),
    response: backupAnswerSchema,
  },
  // Pushes once more after the backup stopped on a refusal.
  "inf:backup:retry": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([]),
    response: backupAnswerSchema,
  },
  // Forgets the attached repository and sends nothing more.
  "inf:backup:stop": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([]),
    response: backupAnswerSchema,
  },
  "inf:backup:restore": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([backupRestoreSchema]),
    response: backupAnswerSchema,
  },
} as const satisfies Record<string, ChannelDeclaration>;
