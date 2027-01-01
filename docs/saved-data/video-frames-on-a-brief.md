# A brief's video frames on its lane row

A crewmate lane row of kind `attachments-kept` that carries a brief's pictures may also carry an optional `frames`:
how many of the last of its `attachments` are a video's frames,
which a retry may go without (`docs/task-capture.md`,
"Videos ride as frames").
It lives in the row's existing `payload` JSON, so no migration adds it, and a row saved before it carries none and reads as before, every picture one the turn needs.
An older build reads past the key and reads the frames as pictures the turn needs, so on a model that reads text only,
or once a frame's copy is gone, that row's retry stops there.
The format revision stays at 1.
