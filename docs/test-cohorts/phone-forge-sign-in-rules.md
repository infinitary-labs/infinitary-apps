# The three rules of a phone's sign-ins to where projects live

`tests/phone-forge-sign-in-rules.bounded.test.ts` runs every order of two requests' events through the phones' own step, in memory.
It tries 897,563 orders, which reach 143,180 standings, and has a budget of 325 s: its fastest run was 43 s on a Mac.
It keeps a digest of each standing rather than its text.
