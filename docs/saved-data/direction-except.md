# Repositories a direction leaves out

Knowledge schema 8 adds `direction_except`,
the repositories a project's direction leaves out (`docs/knowledge.md`),
kept per revision as the JSON list of their ids.
A revision with no row leaves none out,
so every direction an earlier build saved reads as it did.
A direction an earlier build saved for one repository keeps that repository's id as its scope; a direction saved for a whole project keeps the project's id.
An earlier build refuses a schema 8 collection as it refuses any newer one,
so its new agent work pauses until a build that knows the schema opens it.
