# Secrets receipts carry the loader's message when it ended a program

A crewmate's Secrets run of a program that loads its libraries by a path relative to itself (`@rpath/`) aborted before it started, because its private copy sat away from them, and its receipt said only `unknown`.
Such a program now runs where it is, checked again right before it starts, and a program that the system's loader ends with a signal reports the loader's own message (`dyld: Library not loaded: ...`) in the receipt's `loader`, in `status` as help words and in the crewmate's `secrets-use-ended` wake.
The use still ends `unknown`, since a program can print that message itself, and the wake still says not to repeat the request.
Only the loader's message crosses, never the program's other output, and a message that holds a value the run was given is dropped.

Its one home is the host's answer: the words are `SECRETS_LOADER_WORDS` in `src/core/secrets/commandWords.ts`, sent with the receipt and the wake; the crewmate's line at task start and every tool description are unchanged, so the fixed context does not grow.
