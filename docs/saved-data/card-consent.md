# Typed card consent flag

The migration `src/core/storage/migration-steps/card-consent.ts` adds the nullable `cards.consent` integer column (`1` for consent cards, `0` otherwise), published on `v_task_events_v1`.
`CardStore` is its only writer (`CardStore.upsert` on card writes and `CardStore.setConsent` when task-level `allows` or `validationDecision` consent is attached),
computing the value from typed card fields alone without reading card titles or prose;
once set to `1`,
neither method clears it back to `0`.
Existing rows remain null and `v_task_events_v1` falls back to a typed SQL check over `cards.actions_json` and `cards.attachment_json`.
Dropping the column and recreating the views reverses it.
An older build refuses the profile on its migration history (`docs/saved-data-compatibility.md`, "Before services start").
