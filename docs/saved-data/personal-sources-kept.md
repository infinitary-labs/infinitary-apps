# Personal sets kept for each source

A computer that runs work keeps the set of each source beside the home's, in `personal-sources/<key>/` of its work folder, laid out as `personal/` is.
A computer without that folder keeps only the home's set in `personal/`, which is where every earlier build kept it, and an earlier build ignores the folder.
The roster's `personalSources` and an open order's `personalSource` are optional, so an earlier build reads neither and serves the home's set.
