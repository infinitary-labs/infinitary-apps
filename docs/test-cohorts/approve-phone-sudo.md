# The system's own sudo writing one statement

`src/main/approvePhoneCommand.integration.test.ts` keeps the 5 s default.
It runs the system's own sudo, which writes one file in root's folder under `/run` or `/private/var/run`, for a real phone door and Secrets over disposable custody.
Its cases run only on a check's computer whose account runs sudo without a password, and a hosted runner that does not fails the file.
