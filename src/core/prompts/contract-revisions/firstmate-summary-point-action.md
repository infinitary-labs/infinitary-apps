# First mate summary point action

Settings → Intelligence gains the first mate's own summary point, as issue 2469 asked, which follows the shared summary point until the person picks another.
The `firstmate-summary-point` action line is its one home: it changes the choice when asked, and its current value is the choice and the price steps.
The `summary-point` line now says it reaches the first mate only while the first mate has no point of its own.
The action enum grows by one name; the lines' words are read through app_state, not fixed context.
