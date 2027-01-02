# The Linux package helpers' tests on a Mac

`scripts/apt-install.sh` installs packages on Linux, and it also runs on the Bash 3.2 that macOS ships, so `tests/apt-install.test.ts` passes on a Mac.
Bash 3.2 answers 1 both to a read that ran out of time and to the end of the output, so there the helper also reads the clock and whether apt still runs.

`tests/package-check-attempts.test.ts` runs `scripts/package-check-attempts.sh`, which needs GNU `timeout`.
On a Mac without one, `tests/helpers/packageTimeout.ts` puts a Node stand-in on the PATH that starts the command in its own process group and ends the whole group at the limit.

macOS checks a newly written program when it first runs, which was measured to take up to 2.4 seconds.
So on a Mac the same helper runs each stand-in once before the command's half-second limit counts, without running any of a Bash stand-in's own lines.
