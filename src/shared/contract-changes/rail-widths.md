# Rail widths

`inf:settings:layout:get`, `inf:settings:layout:set` and the layout in `shell.preferences` take a new optional field, `railWidths`, the width in px each side rail was dragged to (`left` and `right`, each optional).
A layout without `railWidths` draws both rails at the default width.
A home that does not list this change parses a layout carrying `railWidths` strictly and refuses it, so a window sends `railWidths` only when the person resized a rail.
