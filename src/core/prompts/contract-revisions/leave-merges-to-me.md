# leave-merges-to-me

Issue 2666 asked for a per-project setting that turns off merge cards and merges, leaving finished work at ready for review for the person to merge where the project lives.

- project-settings' `line` names `leaveMerges`: true stops every merge card and merge in the project, leaving finished work at ready for review with its change link, false restores them, and Batched pull requests cannot sit beside it.
- show_merge_card's description tells a crewmate that on a project set to Leave merges to me the card is a note with no actions and its change link, ready for review, and never to offer a merge there.
- The first mate's prompt is unchanged; its fixed context grows only by the `leaveMerges` clause in the project-settings line, about 40 tokens. A crewmate's fixed context grows by one sentence in show_merge_card, about 20 tokens.
