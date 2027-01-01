# A panel can read each account's model list

For #3675, the panel read list (`PANEL_READ_NAMES`) also lets a card declare `models.catalog`, about three more tokens in command help.
`node scripts/served-sentences.ts` marks one sentence for the crewmate and none for the first mate: kept, the `emit --reads` list still names every read it did, with `models.catalog` added after `quota.snapshot`.
