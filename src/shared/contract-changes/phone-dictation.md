A paired phone sends what its microphone heard in numbered pieces, and the home's own dictation answers each with its words (`inf:phone-dictation:piece`).
Each piece names its recording, its number and the lowest number the phone still has no words for; one sent again after a lost connection is answered with the same words.
`inf:phone-dictation:get` says whether the home can, with its speech model's state, and the push `inf:phone-dictation` carries the same on every change.
`inf:phone-dictation:start` gets the model ready when the phone's microphone opens, and `inf:phone-dictation:end` forgets a recording.
Only a phone is answered, and one that only reads from the home changes nothing here as anywhere.
An older home knows none of these, so a phone that reads no `phone-dictation` in its lists shows no microphone.
An older phone never asks them and passes over the push.
