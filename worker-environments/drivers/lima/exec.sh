# The Lima driver's exec face:
#   sh exec.sh <limactl> <state folder> exec [--env NAME]... [--failure-file PATH] <id> -- <command> [argument]...
# This process's own streams become the command's, and its exit code comes back.
# shellcheck source=worker-environments/drivers/exec-face.sh
. "${0%/*}/../exec-face.sh"

# What the driver keeps of the machine (lima.ts).
[ -e "$WORKENV_KEPT/machine" ] || refused id "no such environment"
WORKENV_MACHINE=$(cat "$WORKENV_KEPT/machine")
WORKENV_WORKSPACE=$(cat "$WORKENV_KEPT/workspace")
WORKENV_PATH=$(cat "$WORKENV_KEPT/path" 2>/dev/null) || WORKENV_PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin

inside() {
  "$WORKENV_RUNTIME" --log-level=error shell --tty=false --workdir=/ "$WORKENV_MACHINE" "$@"
}

# As root where the guest lets its user be, since a command can have been.
# shellcheck disable=SC2016
WORKENV_AS_ROOT='
if sudo -n true 2>/dev/null; then exec sudo -n /bin/sh -c "$1" workenv "$2"; fi
exec /bin/sh -c "$1" workenv "$2"
'
sweep() {
  inside /bin/sh -c "$WORKENV_AS_ROOT" workenv "$WORKENV_SWEEP" "$WORKENV_TAG" </dev/null >/dev/null 2>&1
}

# The values and the command's words come first on the input, each on a line of
# its own: a command line can be read by others, and Lima sends a whole command
# as one argument, which the guest's system refuses past 128 KiB. The shell
# reads no further than the lines it was told of.
# shellcheck disable=SC2016
WORKENV_INSIDE='
WORKENV_EXEC=$1 WORKENV_WORKSPACE=$4 PATH=$5
export WORKENV_EXEC WORKENV_WORKSPACE PATH
WORKENV_LEFT=$2 WORKENV_WORDS=$3
set --
# A shell drops the line breaks that end an answer, so one more letter does.
WORKENV_read() { IFS= read -r WORKENV_LINE && WORKENV_VALUE=$(printf %s "${WORKENV_LINE#* }" | base64 -d && echo x); }
while [ "$WORKENV_LEFT" -gt 0 ]; do
  WORKENV_read || exit 125
  export "${WORKENV_LINE%% *}=${WORKENV_VALUE%x}"
  WORKENV_LEFT=$((WORKENV_LEFT - 1))
done
while [ "$WORKENV_WORDS" -gt 0 ]; do
  WORKENV_read || exit 125
  set -- "$@" "${WORKENV_VALUE%x}"
  WORKENV_WORDS=$((WORKENV_WORDS - 1))
done
unset WORKENV_LINE WORKENV_VALUE WORKENV_LEFT WORKENV_WORDS
cd -- "$WORKENV_WORKSPACE" || exit 125
# The shell stays, and turns the signal that ended a command into its exit code.
(exec "$@")
exit $?
'
WORKENV_COUNT=0
for WORKENV_NAME in $WORKENV_NAMES; do WORKENV_COUNT=$((WORKENV_COUNT + 1)); done

line() {
  printf '%s ' "$1"
  printf %s "$2" | base64 | tr -d '\n'
  printf '\n'
}
lines() {
  for WORKENV_NAME in $WORKENV_NAMES; do
    eval "line \"\$WORKENV_NAME\" \"\$$WORKENV_NAME\""
  done
  for WORKENV_WORD; do line word "$WORKENV_WORD"; done
}

exec 3<&0
WORKENV_PIPE=$WORKENV_KEPT/input-$WORKENV_TAG
mkfifo -m 600 "$WORKENV_PIPE" || lost "this exec's input could not be made" true
inside /bin/sh -c "$WORKENV_INSIDE" workenv \
  "$WORKENV_TAG" "$WORKENV_COUNT" "$#" "$WORKENV_WORKSPACE" "$WORKENV_PATH" <"$WORKENV_PIPE" 3<&- &
WORKENV_CLIENT=$!
# It holds the caller's input until it is ended, below, and none of its other streams.
{
  lines "$@"
  exec cat <&3 3<&-
} >"$WORKENV_PIPE" 2>/dev/null &
WORKENV_FEED=$!
exec 3<&-
trap 'kill "$WORKENV_FEED" 2>/dev/null; rm -f "$WORKENV_PIPE"' EXIT
wait "$WORKENV_CLIENT"
WORKENV_CODE=$?
[ "$WORKENV_CODE" != 0 ] || exit 0

# Any other code can be the command's own or Lima's, so ask whether the guest still answers.
[ ! -e "$WORKENV_KEPT/destroyed" ] || refused id "this environment was destroyed"
if inside /bin/sh -c : </dev/null >/dev/null 2>&1; then exit "$WORKENV_CODE"; fi
WORKENV_ABOUT=$("$WORKENV_RUNTIME" list --format '{{.Status}}' "$WORKENV_MACHINE" 2>&1 </dev/null)
case $WORKENV_ABOUT in
  *'unmatched instances'*) refused id "no such environment" ;;
  Running) lost "the guest does not answer" true ;;
  Stopped | Broken) lost "the environment has stopped" false ;;
esac
lost "$WORKENV_RUNTIME does not answer" true
