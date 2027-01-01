# Open a file you sent

A new read, `inf:files:sent`, answers a piece of a file the captain sent: it takes the record that sent it, the file's number from 1 and an offset, and answers the piece with the file's name, size and SHA-256, or that its kept copy is gone or changed, or that the file was too large to copy and stays where it was sent from.
A record or number that names no file that opens is refused.
Each entry of `files` on a captain's line, round, past card or Crewmate tab line may carry `open`: the record and number to read it by, never where its copy lives.
An entry without `open` shows its name and size alone, as a view from before shows every entry.
An older home sends no `open`, so nothing asks it the read.
