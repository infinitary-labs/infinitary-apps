The `inf:cards:inventory` read exposes only live stage card IDs, titles and current-update viewed state.
An older home without the read refuses the request, so a panel treats the inventory as unavailable rather than empty.
A view without this change reads panel declarations as a closed list, so the home omits personal panels, drafts and app panels declaring this read from that view's panel lists.
