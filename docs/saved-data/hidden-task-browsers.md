# Hide task browsers in the home's saved answer

The work folder's `home-browser-engine.json` ("The home's saved browser keys" in `docs/saved-data-compatibility.md`) holds `hidden`,
whether the person's Hide task browsers was on in the home's last answer (`hidden-task-browsers` in `src/shared/contract-changes/`).
A file without it reads as off, so the browsers there keep their window.
An app built before it leaves it out when it rewrites the file, so a newer app there reads off until the home answers again.
No database migration or saved-data format boundary changes.
