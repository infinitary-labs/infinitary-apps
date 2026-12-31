# Starting a DeepSeek Harness session

`infinitary-dsh-axi start` (`start_dsh_session`,
`src/core/orchestrator/dshSessionTools.ts`) starts a DeepSeek Harness session of DSH's own harness in a project's folder (`--project`;
the personal workspace when absent) with a prompt (`--prompt`),
on the DSH profile's default model or the one named (`--model`).
It is not a crewmate:
no task,
no card and no Infinitary tools,
and the session runs on DSH's own coding tools (`src/core/dsh/dshSessionStart.ts`,
`docs/dsh-client.md`,
"The sessions open on this computer").
