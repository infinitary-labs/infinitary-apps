# Settings shows and manages the folder of Claude setup tokens

Three requests join Settings → Intelligence: `inf:settings:claude-tokens:get` reads the folder as a view (`claudeTokenFolderViewSchema`, `src/shared/claudeTokenFolder.ts`): each token by account with a fingerprint, its health, the one in use and the pinned account, the files passed over with their reasons, and what the next launch would sign in with.
`inf:settings:claude-tokens:change` pins an account or makes an open token file private, and `inf:settings:claude-tokens:mint` starts, polls, answers and cancels a guided add of a token.
A view never carries a token's value, only its fingerprint.
A view paired with a home from before gets no answer and shows no section.
