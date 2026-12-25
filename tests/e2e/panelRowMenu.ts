import type { Locator } from "@playwright/test";

/** The ⋯ at the end of a panel's row in Settings → Panels, and the menu it opens. */
export const rowMenuButton = (row: Locator): Locator => row.locator('[aria-haspopup="menu"]');

export const rowMenuItem = (row: Locator, id: "projects" | "share" | "remove"): Locator =>
  row.page().locator(`[role="menu"] [data-menu-item="${id}"]`);

/** Opens the row's menu and picks one of its items. */
export async function pickFromRow(
  row: Locator,
  id: "projects" | "share" | "remove",
): Promise<void> {
  await rowMenuButton(row).click();
  await rowMenuItem(row, id).click();
}
