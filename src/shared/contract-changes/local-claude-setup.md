The Claude provider and account rows can report `localClaude: true` to advertise and identify the local setup on the computer that runs work.
On a new account, `inf:accounts:add` and `inf:sign-ins:start` accept the optional `localClaude: true` choice.
Only the computer running Claude selects its executable and checks its sign-in.
Older computers do not offer the choice, and a window or home refuses to send the choice to a computer that cannot honor it.
