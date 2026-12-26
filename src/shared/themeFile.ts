import { z } from "zod";
import { themeBase } from "./colorThemes";
import { savedOwnThemeSchema } from "./ownColorThemes";
import type { Theme } from "./preferences";

// Only the choice travels with the look. The file and its colors stay on the desktop.
export const THEME_FILE_ID = "local-file";
export const THEME_FILE_NAME = ".infinitary-theme.json";

export const themeFileSchema = z
  .strictObject({
    colors: savedOwnThemeSchema.shape.colors.nullable(),
    status: z.enum(["ready", "missing", "invalid"]),
  })
  .nullable();
export type ThemeFile = z.infer<typeof themeFileSchema>;

export function windowTheme(
  look: { theme: Theme; colorTheme?: string | null | undefined },
  file: ThemeFile,
): Theme {
  return look.colorTheme === THEME_FILE_ID && file?.colors
    ? themeBase(file.colors.background)
    : look.theme;
}
