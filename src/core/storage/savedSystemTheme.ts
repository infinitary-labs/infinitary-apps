import { type Appearance, appearanceSchema } from "@shared/preferences";
import { z } from "zod";

const savedSystemThemeSchema = appearanceSchema
  .pick({ theme: true, colorTheme: true, themeMode: true, themePalettes: true })
  .extend({ version: z.literal(1) });

export function savedSystemTheme({ theme, colorTheme, themeMode, themePalettes }: Appearance) {
  if (!themeMode && !themePalettes) return null;
  return { version: 1, theme, colorTheme, themeMode, themePalettes };
}

/** An older build can pick a different fixed look without knowing this record. */
export function readSystemTheme(value: unknown, theme: Appearance["theme"], color?: string) {
  const saved = savedSystemThemeSchema.safeParse(value).data;
  if (!saved) return {};
  return {
    ...(saved.theme === theme && saved.colorTheme === color && saved.themeMode
      ? { themeMode: saved.themeMode }
      : {}),
    ...(saved.themePalettes ? { themePalettes: saved.themePalettes } : {}),
  };
}
