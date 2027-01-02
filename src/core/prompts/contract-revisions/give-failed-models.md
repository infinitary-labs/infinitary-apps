# A failed give names the models whose test failed

Outside issue #4146: a give of a kept key to a custom API connection tests every model, and one that failed told its asker only that the service refused the key or could not be reached, or something changed first.
The asker could not tell a wrong model name from a refused key or a rate limit, so it could not correct the ask, and the person was left to set the connection up by hand.

The wake `secrets-give-ended` now names each model that failed and why: key refused, access refused, rate limit, timeout, unreachable, incompatible, request refused, not found or token limits, with the HTTP status where there is one.
It says a model it does not name may be untested, since the test stops at a failure.
It never holds the key or the service's own words.
Every other failed give keeps its sentence.

The rule's one home is that wake, so the fixed part does not grow.
No served sentence was removed or altered.
