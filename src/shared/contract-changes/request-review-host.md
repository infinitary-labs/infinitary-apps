# The host's Request review requests

A view can ask the new `inf:cards:review-menu` request for who a merge card's Request review menu lists, and the new `inf:cards:request-review` request to mark a draft ready and ask the picked people.
A card action gains an optional `menu` marker, `review`, and a host action gains the op `request-review`; only the home adds them.
An older view reads neither and never receives them, because the home adds the action only once a view can draw it, and an older home answers the new requests as unknown requests.
