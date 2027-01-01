# Wait command line for Pi and Claude crewmates

Issue #2721 and the approved response to PR #2978 review comment 8174288042 add one served line (`CREWMATE_WAIT_LINE`) telling Pi and Claude crewmates about `infinitary-wait-axi`.

- Home: `CREWMATE_WAIT_LINE` in `src/core/pi/piResources.ts`, gated by `wait` on `buildCrewmateSystemPrompt`.
- Served to Pi and Claude crewmates with a local shell (outside a container, not fenced) or on a remote computer that lists the `wait-command` contract change.
- Not served to Antigravity crewmates, containerized crewmates, fenced readers, or remote computers without `wait-command`.
- Cost: about 76 tokens by the characters-per-four estimate (302 characters) on an eligible crewmate; the first mate's fixed prompt is unchanged.
