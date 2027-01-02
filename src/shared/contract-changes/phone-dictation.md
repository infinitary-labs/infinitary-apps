A paired phone sends what its microphone heard one piece at a time, and the home's own dictation answers each with its words (`inf:phone-dictation:piece`).
The home keeps nothing of a recording: the phone numbers its pieces, sends again one that got no answer and places the words by number.
`inf:phone-dictation:get` says whether the home can, with its speech model's state, and the push `inf:phone-dictation` carries the same on every change.
`inf:phone-dictation:start` gets the model ready when the phone's microphone opens.
Any view may read `inf:phone-dictation:get`; only a phone is answered on the other two, and one that only reads from the home changes nothing here as anywhere.
An older home knows none of these, so a phone that reads no `phone-dictation` in its lists shows no microphone.
An older phone never asks them and passes over the push.
