The layout may carry `railWidths`, each side rail's dragged width as a share of the window: `left` and `right`, where a rail with none is its default width.
A layout written without it keeps the saved widths, and one written with it empty takes both back.
Views without this change are not sent the field, so their rails keep the default width, and a layout they write keeps the saved widths.
