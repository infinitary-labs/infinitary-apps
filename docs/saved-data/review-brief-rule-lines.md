# A review brief's rule lines

A review task's delivery JSON may carry `briefRuleLines` (`TaskDelivery.briefRuleLines`):
the indexes of the lines of its saved brief whose rules depend on whether the computer that runs the review keeps a finding's wait.
`docs/delivery-rigor.md`, "A finding that waits on other work", says what those rules are.
The host writes them once, with the brief, when it commissions the review, and serving that brief on another computer rewords only those lines (`fitBriefWaits`).
A review saved without them, as every review an older build commissioned, is served as written: its brief names no finding's wait.
An older build never reads them, and they are in the delivery JSON, so no migration or saved-data format revision is needed.
