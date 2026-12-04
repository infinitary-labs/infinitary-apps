A card action may return `staysOpen` when it starts a non-settling operation.
The receipt also carries a refusal, so older clients retain their local draft instead of treating it as an accepted choice.
Merge-card operations use a typed `merge-card:` argument on the existing `keep-delivery` effect, while its earlier arguments remain inert.
