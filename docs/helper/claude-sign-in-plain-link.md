# A Claude sign-in's link is asked for plain

Each `claude auth login --claudeai` the app runs, on the home and on a computer that runs work, also sets `FORCE_HYPERLINK=0`, which asks for a plain link.
In a terminal that turns hyperlinks on, the client otherwise wraps the link in hyperlink codes, even when its output is piped.
