# Review check approval

A review finding may bind its builder's check requests to one action, naming the rest in `validation_request.checks`. The captain's yes covers only those checks on the builder and its continuing work, and never a merge. The `emit_card.validation_request` parameter is the one home for this rule; it adds about 25 tokens to the tool description.
