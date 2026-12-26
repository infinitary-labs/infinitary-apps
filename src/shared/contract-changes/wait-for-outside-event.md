The app adds a crewmate `wait_for` tool that registers one condition (a URL answering, a file appearing or a command exiting) and a timeout as a background watcher, then ends its turn; the watcher's exit wakes the crewmate when the condition holds or the timeout passes.
A computer that runs work serves `wait_for` beside its crewmate as a background job of the crewmate's own shell, and needs no new request or push.
A home names `wait_for` only to a computer whose hello lists the change; a crewmate on an older computer gets no `wait_for` tool.
The `background_work_changed` event's `job` carries an optional `selfWaking` marker when a Pi job ends by itself, so the home asks the crewmate for no check-back; an older home ignores the field.
