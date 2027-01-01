# A review's held missing verdict

A review task's delivery facts may carry an optional `heldUnstated`, the missing-verdict notice kept while its reviewer's background job runs (`docs/delivery-rigor.md`); `Reviews` is its only writer.
It is saved inside the delivery evidence's JSON, so no migration adds it.
An older build reads past it and sends no notice for a verdict a newer build was still holding; a newer build that opens the record again sends it, unless a later report replaced it.
