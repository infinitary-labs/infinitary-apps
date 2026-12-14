import {
  posixFolderChecks,
  posixOpening,
  printable,
  refuseUnprintable,
  shellQuote,
  type WrapperInput,
  type WrapperWords,
} from "./wrapper";

/** The words Fill in iTerm's window prints before the prompt: the wrapper's, and where the command waits. */
export type FillerWords = WrapperWords & {
  /** "The step's command is at the prompt below. ..." */
  filled: string;
};

export type FillerInput = Omit<WrapperInput, "words"> & { words: FillerWords };

/** The zsh startup folder Fill in iTerm's shell starts with, inside the private folder. */
export const FILL_ZDOTDIR = "zdot";
/** The file in the private folder holding the command, read by the shell as data. */
export const FILL_COMMAND = "command";
/** The `.command` file iTerm opens. */
export const FILL_LAUNCHER = "step.command";

/**
 * The script iTerm runs for Fill in iTerm (docs/required-actions.md, "Fill
 * in iTerm"): the same opening and folder checks as Run in Terminal's
 * wrapper, then it becomes the Mac's /bin/zsh, as a login shell, with the
 * private folder's startup files in front of the person's zsh files. Nothing here runs the
 * command: the startup files put it in the line editor and only the
 * person's Return runs it. The process keeps its number through `exec`, so
 * `pid` names the shell the app watches.
 */
export function posixFiller(input: FillerInput): string {
  refuseUnprintable(input);
  const q = shellQuote;
  const w = input.words;
  const line = (name: string, text: string | undefined) =>
    `  ${name}=${q(text === undefined ? "" : printable(text))}`;
  // i18n-exempt: shell code; every word a person reads comes from `words`.
  return [
    "#!/bin/sh",
    "infinitary_fill() {",
    `  dir=${q(input.dir)}`,
    `  folder=${q(input.folder ?? "")}`,
    `  version=${q(input.version ?? "")}`,
    line("w_from", w.from),
    line("w_folder", w.folder),
    line("w_version", w.version),
    line("w_folder_missing", w.folderMissing),
    line("w_folder_version", w.folderVersion),
    line("w_folder_edits", w.folderEdits),
    line("w_close", w.close),
    line("w_filled", w.filled),
    ...posixOpening(),
    ...posixFolderChecks(),
    `  printf '\\n%s\\n\\n' "$w_filled"`,
    // zsh reads its startup files from ZDOTDIR; the person's own folder rides along to be read in turn.
    `  exec env ZDOTDIR="$dir/${FILL_ZDOTDIR}" INFINITARY_FILL_HOME="\${ZDOTDIR:-$HOME}" INFINITARY_FILL_SET="\${ZDOTDIR+1}" /bin/zsh -il`,
    "}",
    "infinitary_fill; exit 0",
    "",
  ].join("\n");
}

/**
 * The startup file `name` reads the person's own file of that name from
 * the folder zsh would have read it from, with ZDOTDIR set to that folder
 * while it runs, and notes where ZDOTDIR points after it, since a person's
 * `.zshenv` may move it.
 */
function readTheirs(name: string): string[] {
  // i18n-exempt: shell code
  return [
    "ZDOTDIR=$_inf_home",
    `[[ -r $ZDOTDIR/${name} ]] && builtin source -- "$ZDOTDIR/${name}"`,
    "_inf_home=$ZDOTDIR",
    "ZDOTDIR=$_inf_zdot",
  ];
}

/**
 * The private zsh startup folder: each file reads the person's own, so the
 * window is their shell with their prompt, history and hooks, and the last
 * one has the line editor take the step's command as its first line. The
 * functions are defined in `.zshenv`, before any of the person's files, so
 * none of their aliases can change what they say; each command they call is
 * a builtin or reached past aliases and functions.
 *
 * Return on the unedited line runs it: `preexec` compares everything the
 * editor accepted since the fill - each line a continuation prompt took
 * too - with the command and leaves `running`, and the next `precmd`,
 * first in line so it reads the command's own status, writes `ran
 * <status>`; a command that ends the shell itself writes it from
 * `zshexit`, except status 1, which a hang-up gives too. Any other input runs as the
 * person's own and writes `not-run declined`. Either way the hooks come out
 * after their first word. The person's own startup files and first prompt
 * hooks may move the shell away from the step's folder, so startup and
 * again the editor's first start go back to it and check its version and
 * edits, or refuse as the launcher would.
 */
export function zshStartup(
  input: Pick<FillerInput, "dir" | "folder" | "version" | "words">,
): Record<string, string> {
  const q = shellQuote;
  const w = input.words;
  // i18n-exempt: shell code; every word a person reads comes from `words`.
  const zshenv = [
    "_inf_zdot=$ZDOTDIR",
    // Kept in the environment until startup ends, so a zsh a person's file starts reads theirs too.
    // biome-ignore lint/suspicious/noTemplateCurlyInString: zsh's own expansion, as the startup file holds it
    "_inf_home=${INFINITARY_FILL_HOME:-$HOME}",
    "_inf_set=$INFINITARY_FILL_SET",
    `typeset -g _inf_dir=${q(input.dir)}`,
    `typeset -g _inf_folder=${q(input.folder ?? "")}`,
    `typeset -g _inf_version=${q(input.version ?? "")}`,
    `typeset -g _inf_w_missing=${q(printable(w.folderMissing))}`,
    `typeset -g _inf_w_version=${q(printable(w.folderVersion))}`,
    `typeset -g _inf_w_edits=${q(printable(w.folderEdits))}`,
    "_inf_finish() {",
    "  emulate -L zsh",
    '  builtin print -r -- "$1" >| "$_inf_dir/status.tmp" && \\command mv -f -- "$_inf_dir/status.tmp" "$_inf_dir/status"',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: zsh's own expansion, as the startup file holds it
    "  preexec_functions=(${preexec_functions:#_inf_preexec})",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: zsh's own expansion, as the startup file holds it
    "  precmd_functions=(${precmd_functions:#_inf_precmd})",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: zsh's own expansion, as the startup file holds it
    "  zshexit_functions=(${zshexit_functions:#_inf_zshexit})",
    "  _inf_unwrap zle-line-init _inf_line_init _inf_their_line_init",
    "  _inf_unwrap zle-line-finish _inf_line_finish _inf_their_line_finish",
    "  unset _inf_dir _inf_folder _inf_version _inf_w_missing _inf_w_version _inf_w_edits _inf_command _inf_accepted _inf_ran _inf_why _inf_say _inf_filled",
    "}",
    // Our editor widget takes a hook's place and calls the widget that held it first, whatever
    // that one returns: zsh's own hook list stops at a widget that fails, and a widget run after
    // ours could still move the shell or change the line. Without the -w, the one it calls
    // sees the hook's own name in WIDGET, as zsh's hook list reads it.
    "_inf_wrap() {",
    "  emulate -L zsh",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: zsh's own expansion, as the startup file holds it
    "  (( ${+widgets[$1]} )) && zle -A $1 $3",
    "  zle -N $1 $2",
    "}",
    // Gives the hook back to the widget it held, unless something has taken it since.
    "_inf_unwrap() {",
    "  emulate -L zsh",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: zsh's own expansion, as the startup file holds it
    "  [[ ${widgets[$1]-} == user:$2 ]] || return 0",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: zsh's own expansion, as the startup file holds it
    "  if (( ${+widgets[$3]} )); then zle -A $3 $1; zle -D $3; else zle -D $1; fi",
    "}",
    // Each line the editor accepts, a continuation prompt's included, adds to what Return sent,
    // as the person's own widgets left it; a first line taken anywhere but a command's own start
    // makes the whole no command of the step's.
    "_inf_line_finish() {",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: zsh's own expansion, as the startup file holds it
    '  if (( ${+widgets[_inf_their_line_finish]} )); then zle _inf_their_line_finish -f nolast -N -- "$@" || :; fi',
    "  emulate -L zsh",
    "  [[ -n $_inf_dir ]] || return 0",
    "  [[ -z $_inf_accepted && $CONTEXT != start ]] && typeset -g _inf_accepted=$'\\n'",
    "  typeset -g _inf_accepted=$_inf_accepted$BUFFER$'\\n'",
    "}",
    "_inf_preexec() {",
    "  emulate -L zsh",
    "  if [[ -n $_inf_ran ]]; then return; fi",
    "  if [[ $_inf_accepted == \"$_inf_command\"$'\\n' ]]; then",
    '    : >| "$_inf_dir/running"',
    "    typeset -g _inf_ran=1",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: zsh's own expansion, as the startup file holds it
    "    preexec_functions=(${preexec_functions:#_inf_preexec})",
    "  else",
    '    _inf_finish "not-run declined"',
    "  fi",
    "}",
    "_inf_precmd() {",
    "  local code=$?",
    "  emulate -L zsh",
    "  [[ -n $_inf_ran ]] || return $code",
    '  _inf_finish "ran $code"',
    "  return $code",
    "}",
    // A hang-up also ends zsh through its exit, with status 1, the signal's number, so 1 here
    // stays unknown: a window closed during the command must not read as the command's result.
    "_inf_zshexit() {",
    "  local code=$?",
    "  emulate -L zsh",
    '  [[ -n $_inf_ran && $code != 1 ]] && _inf_finish "ran $code"',
    "  return $code",
    "}",
    "_inf_refuse() {",
    "  emulate -L zsh",
    '  builtin print -r -- "$2"',
    '  _inf_finish "$1"',
    "}",
    // Puts the shell in the step's folder and checks its version and edits; on a refusal,
    // _inf_why holds the status and _inf_say the words. Arguments go to cd.
    "_inf_place() {",
    "  emulate -L zsh",
    "  [[ -n $_inf_folder ]] || return 0",
    '  if [[ $PWD != "$_inf_folder" ]] && ! builtin cd "$@" -- "$_inf_folder" 2>/dev/null; then',
    '    typeset -g _inf_why="not-run folder-missing" _inf_say=$_inf_w_missing; return 1',
    "  fi",
    "  [[ -n $_inf_version ]] || return 0",
    "  local head edits",
    "  head=$(\\command git rev-parse HEAD 2>/dev/null) || head=",
    '  if [[ $head != "$_inf_version" ]]; then',
    '    typeset -g _inf_why="not-run folder-version $head" _inf_say="$_inf_w_version $head"; return 1',
    "  fi",
    "  edits=$(\\command git status --porcelain 2>/dev/null) || edits=unreadable",
    '  if [[ -n $edits ]]; then typeset -g _inf_why="not-run folder-edits" _inf_say=$_inf_w_edits; return 1; fi',
    "}",
    "_inf_start() {",
    "  emulate -L zsh",
    '  if ! _inf_place; then _inf_refuse "$_inf_why" "$_inf_say"; return; fi',
    // read -d '' keeps every byte, trailing newlines included, and ends at the file's end with status 1.
    "  typeset -g _inf_command= _inf_accepted=",
    "  IFS= builtin read -r -d '' _inf_command < \"$_inf_dir/command\"",
    "  zmodload zsh/zleparameter",
    "  _inf_wrap zle-line-init _inf_line_init _inf_their_line_init",
    "  _inf_wrap zle-line-finish _inf_line_finish _inf_their_line_finish",
    "  preexec_functions=(_inf_preexec $preexec_functions)",
    "  precmd_functions=(_inf_precmd $precmd_functions)",
    "  zshexit_functions=(_inf_zshexit $zshexit_functions)",
    "}",
    // The first prompt's own hooks, the person's precmd and editor widgets among them, run after
    // startup and may move the shell or touch the folder, so the line is filled only after them,
    // following the last check.
    "_inf_line_init() {",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: zsh's own expansion, as the startup file holds it
    '  if (( ${+widgets[_inf_their_line_init]} )); then zle _inf_their_line_init -f nolast -N -- "$@" || :; fi',
    "  emulate -L zsh",
    "  [[ -n $_inf_dir && -z $_inf_filled ]] || return 0",
    "  typeset -g _inf_filled=1",
    "  local here=$PWD",
    "  if ! _inf_place -q; then",
    "    zle -I",
    '    _inf_refuse "$_inf_why" "$_inf_say"',
    "    return",
    "  fi",
    '  [[ $PWD == "$here" ]] || zle reset-prompt',
    "  BUFFER=$_inf_command",
    "  CURSOR=$#BUFFER",
    "}",
    ...readTheirs(".zshenv"),
    "",
  ];
  // /etc/zshrc names the history file by ZDOTDIR, which is this folder while it runs.
  // i18n-exempt: shell code; this shell prints no words of its own.
  const zshrc = [
    'if [[ $HISTFILE == "$_inf_zdot/.zsh_history" ]]; then HISTFILE=$_inf_home/.zsh_history; fi',
    ...readTheirs(".zshrc"),
    "",
  ];
  // i18n-exempt: shell code; this shell prints no words of its own.
  const zlogin = [
    ...readTheirs(".zlogin"),
    // ZDOTDIR goes back to what the person's shell would hold: theirs, or unset.
    "if [[ -n $_inf_set ]]; then export ZDOTDIR=$_inf_home",
    'elif [[ $_inf_home != "$HOME" ]]; then typeset +x ZDOTDIR=$_inf_home',
    "else unset ZDOTDIR; fi",
    "unset _inf_zdot _inf_home _inf_set INFINITARY_FILL_HOME INFINITARY_FILL_SET",
    "_inf_start",
    "",
  ];
  return {
    ".zshenv": zshenv.join("\n"),
    ".zprofile": [...readTheirs(".zprofile"), ""].join("\n"),
    ".zshrc": zshrc.join("\n"),
    ".zlogin": zlogin.join("\n"),
  };
}
