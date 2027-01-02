/**
 * The languages a change's lines are colored in (docs/card-authoring.md,
 * "Reading a change's lines"): the common ones, each grammar loaded from the
 * app itself the first time a file needs it. Any other file reads as plain
 * text.
 */

type Grammar = () => Promise<{ default: never }>;

/** A rule's optional group that starts where its line does, as a grammar's JSON spells it: `(^[ \\t]+)?`. */
const OPTIONAL_START = /\((\?:)?\^((?:[^()\\]|\\.)*)\)\?/g;

/**
 * A grammar whose rules mean the same in every engine. Safari's tries a pattern with such a group at a line's start
 * alone, as if the group had to match, so a comment after code never read as one. A second choice that never matches
 * keeps the group optional there, and changes nothing elsewhere.
 */
export function sameInEveryEngine<Rules>(rules: Rules): Rules {
  return JSON.parse(JSON.stringify(rules).replace(OPTIONAL_START, "($1^$2|(?!))?")) as Rules;
}

/** Each grammar under the name its own file gives it. */
const grammar =
  (load: () => Promise<unknown>): Grammar =>
  async () => ({
    default: sameInEveryEngine(((await load()) as Awaited<ReturnType<Grammar>>).default),
  });

export const LANGUAGES = {
  typescript: grammar(() => import("@shikijs/langs/typescript")),
  tsx: grammar(() => import("@shikijs/langs/tsx")),
  javascript: grammar(() => import("@shikijs/langs/javascript")),
  jsx: grammar(() => import("@shikijs/langs/jsx")),
  json: grammar(() => import("@shikijs/langs/json")),
  jsonc: grammar(() => import("@shikijs/langs/jsonc")),
  css: grammar(() => import("@shikijs/langs/css")),
  scss: grammar(() => import("@shikijs/langs/scss")),
  less: grammar(() => import("@shikijs/langs/less")),
  html: grammar(() => import("@shikijs/langs/html")),
  vue: grammar(() => import("@shikijs/langs/vue")),
  svelte: grammar(() => import("@shikijs/langs/svelte")),
  markdown: grammar(() => import("@shikijs/langs/markdown")),
  yaml: grammar(() => import("@shikijs/langs/yaml")),
  toml: grammar(() => import("@shikijs/langs/toml")),
  xml: grammar(() => import("@shikijs/langs/xml")),
  ini: grammar(() => import("@shikijs/langs/ini")),
  python: grammar(() => import("@shikijs/langs/python")),
  ruby: grammar(() => import("@shikijs/langs/ruby")),
  go: grammar(() => import("@shikijs/langs/go")),
  rust: grammar(() => import("@shikijs/langs/rust")),
  java: grammar(() => import("@shikijs/langs/java")),
  kotlin: grammar(() => import("@shikijs/langs/kotlin")),
  swift: grammar(() => import("@shikijs/langs/swift")),
  c: grammar(() => import("@shikijs/langs/c")),
  cpp: grammar(() => import("@shikijs/langs/cpp")),
  "objective-c": grammar(() => import("@shikijs/langs/objective-c")),
  csharp: grammar(() => import("@shikijs/langs/csharp")),
  php: grammar(() => import("@shikijs/langs/php")),
  sql: grammar(() => import("@shikijs/langs/sql")),
  graphql: grammar(() => import("@shikijs/langs/graphql")),
  shellscript: grammar(() => import("@shikijs/langs/shellscript")),
  powershell: grammar(() => import("@shikijs/langs/powershell")),
  docker: grammar(() => import("@shikijs/langs/docker")),
  make: grammar(() => import("@shikijs/langs/make")),
  diff: grammar(() => import("@shikijs/langs/diff")),
  lua: grammar(() => import("@shikijs/langs/lua")),
  dart: grammar(() => import("@shikijs/langs/dart")),
  scala: grammar(() => import("@shikijs/langs/scala")),
  elixir: grammar(() => import("@shikijs/langs/elixir")),
  r: grammar(() => import("@shikijs/langs/r")),
  proto: grammar(() => import("@shikijs/langs/proto")),
} as const;

type Language = keyof typeof LANGUAGES | "text";

/** Each language by the endings its files carry. */
// i18n-exempt: file endings, never shown to a person
const ENDINGS: Record<Exclude<Language, "text">, string> = {
  typescript: "ts mts cts",
  tsx: "tsx",
  javascript: "js mjs cjs",
  jsx: "jsx",
  json: "json webmanifest",
  jsonc: "jsonc json5",
  css: "css",
  scss: "scss",
  less: "less",
  html: "html htm",
  vue: "vue",
  svelte: "svelte",
  markdown: "md mdx markdown",
  yaml: "yaml yml",
  toml: "toml",
  xml: "xml svg plist xsd xsl csproj storyboard xib",
  ini: "ini cfg conf properties editorconfig gitconfig",
  python: "py pyi",
  ruby: "rb rake gemspec podspec",
  go: "go",
  rust: "rs",
  java: "java",
  kotlin: "kt kts",
  swift: "swift",
  c: "c h",
  cpp: "cpp cc cxx hpp hh hxx",
  "objective-c": "m mm",
  csharp: "cs",
  php: "php",
  sql: "sql",
  graphql: "graphql gql",
  shellscript: "sh bash zsh env",
  powershell: "ps1 psm1",
  docker: "dockerfile",
  make: "mk mak",
  diff: "diff patch",
  lua: "lua",
  dart: "dart",
  scala: "scala sc",
  elixir: "ex exs",
  r: "r",
  proto: "proto",
};

const BY_ENDING = new Map<string, Language>(
  Object.entries(ENDINGS).flatMap(([language, endings]) =>
    endings.split(" ").map((ending) => [ending, language as Language] as const),
  ),
);

/** Files known by their whole name. */
const BY_NAME = new Map<string, Language>([
  ["dockerfile", "docker"],
  ["makefile", "make"],
  ["gemfile", "ruby"],
  ["rakefile", "ruby"],
  ["podfile", "ruby"],
  ["tsconfig.json", "jsonc"],
]);

/** The language a file is read in, by its name alone. */
export function codeLanguageOf(path: string): Language {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const ending = name.slice(name.lastIndexOf(".") + 1);
  return BY_NAME.get(name) ?? (ending === name ? undefined : BY_ENDING.get(ending)) ?? "text";
}
