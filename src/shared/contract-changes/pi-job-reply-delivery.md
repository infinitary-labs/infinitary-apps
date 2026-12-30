The `inf:session:prompt` order can name the job exits it serves so the work host keeps identical Pi app commands from running again until the provider answers that prompt.
A home sends `jobReplies` only to a work host that lists this change, and a work host keeps the duplicate guard past job exit only when its home lists it.
An older peer keeps the pending-request guard without a delivery acknowledgement.
