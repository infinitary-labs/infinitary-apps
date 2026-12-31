# Starting a DeepSeek Harness session from the first mate

The captain asked to start DeepSeek Harness sessions from the first mate, with DeepSeek Harness's sessions shown on the orbit and `dsh` as a subscription target.
The first mate gains one tool, `start_dsh_session` (`infinitary-dsh-axi start`, `src/core/orchestrator/dshSessionTools.ts`): a new DSH session of DSH's own harness on this computer, with a prompt (`--prompt`), in a project's folder (`--project`; the personal workspace when absent), on the DSH profile's default model or the one named (`--model`).
It is not a crewmate: no task, no card and no Infinitary tools, and the first mate does not follow its work.
The tool's own description is the one home of when to call it: when the captain asks to start a DeepSeek Harness session, or wants work done by DeepSeek Harness itself rather than by a crewmate.
Its three field descriptions are short placeholders, so the command's template shows them.
The first mate's fixed context grows by the tool's description and fields, about 120 tokens, and stays under its hard line.
