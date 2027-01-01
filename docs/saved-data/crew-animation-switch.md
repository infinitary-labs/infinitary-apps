# The crew animation's switch

The crew animation's switch (`docs/crew-orbits.md`,
"Showing and hiding the crew") is the `crew-animation` settings row,
written only while the animation is off,
so a profile with nothing chosen needs no migration and an older build ignores the row and draws the crew as it always did.
The appearance it hands a view carries `showCrew` only for a view whose hello lists the `crew-animation` change (`unreadLook`), since an older view's strict look refuses a field it does not know.
