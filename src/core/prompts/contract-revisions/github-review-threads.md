The Pull request comments runbook uses `github_review_threads` to find the GitHub node ID for a line comment's thread, then `github_set_review_thread` to resolve it after the reply on the task's own pull request.
The tools' descriptions name the input, scope, and read-back after an uncertain write.
The runbook keeps the manual fallback where the tool cannot resolve the thread.
First mate tools and the fixed first mate prompt are unchanged.
