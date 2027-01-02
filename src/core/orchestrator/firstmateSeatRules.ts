/**
 * Consecutive flagship runaways (max_time_limit / token-generation /
 * turn-timeout) after which Firstmate refuses a new turn until Retry.
 * Does not change the captain's chosen flagship model.
 */
export const RUNAWAY_REFUSE_AFTER = 2;

/** The inbox ref the moved seat's wake rides (W1 S9). */
export const SEAT_MOVED_REF = "seat-moved";
