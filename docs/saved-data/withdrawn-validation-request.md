# A withdrawn validation request

A live-validation request on a task's delivery record may carry an optional `withdrawal`.
It says when, why and by whom the request was withdrawn (`docs/delivery-rigor.md`, "Visible validation effects").
A withdrawn request's state is `expired`, one every build already knows, and the key sits inside JSON the record already keeps, so it needs no migration and the format revision stays 1.
A record written before the key existed holds none, and its requests read as they did.
An older build ignores the key and reads the request as expired: it never starts it, and its consent reads name it as a yes that lapsed or a request the app ended.
An older build may still list it in a review's assignment, which clears nothing it could start.
