# Repository lint and format

`pnpm check` runs the shared Oxc check in `scripts/oxc.ts`, then the project-specific checks from `package.json`.
The hosted code checks run the same command.
`pnpm lint` runs oxlint and the repository's lint-only checks, including the ESLint design adherence check.
`pnpm format` applies oxfmt without applying lint fixes or sorting imports.
`pnpm check:changed` checks the changed files, and `pnpm check:quick` applies safe lint fixes before formatting them.
Both use the same scope as the whole-tree check: `src/`, `tests/`, `worker-environments/` and selected root files, with the exclusions in the respective tool configurations.
Generated outputs are owned by their generators, not the formatter. The architecture map template is also excluded because its whitespace is copied verbatim into generated HTML.

The project JS plugin is in `tests/lint/project-rules.mjs`.
Oxlint's JS plugins are alpha, so oxlint is pinned to an exact version and upgrades run the real CLI tests of the project rules.
Use `// oxlint-disable-next-line project/<rule> -- <reason>` for a project-rule exception and the corresponding native rule id for an oxlint-rule exception.

## Differences from Biome

The migration matches rule intent, not exact diagnostic locations or autofixes across unrelated implementations.
Oxlint combines unused variables, parameters and imports in `no-unused-vars`; its exempt names and reporting boundaries are not three independent Biome rules.
The project owns the import fence, including dynamic imports of string literals, and checks duplicate JSON keys separately because oxlint only handles code.
Oxlint retains the computed-object-key part of `useLiteralKeys` but does not check bracket property access.
Oxfmt preserves the import order it reads; it does not enforce Biome's organize-imports suggestions.

The following code checks have no full replacement:

| Biome group | Differences |
| --- | --- |
| `a11y` | `noSvgWithoutTitle` is not checked for inline SVG; the matching media and JSX label rules still run. |
| `complexity` | Dropped `noEmptyTypeParameters`, `noFlatMapIdentity`, `noThisInStatic`, `noUselessStringRaw`, `noUselessContinue`, `noUselessUndefinedInitialization`, `useOptionalChain` and `useSimpleNumberKeys`; `useLiteralKeys` is partial as described above. |
| `correctness` | Dropped `noStringCaseMismatch` and `noVoidTypeReturn`; the separate `no-invalid-void-type` rule remains. |
| `performance` | Dropped `noDynamicNamespaceImportAccess`; the accumulating-spread rule still runs. |
| `style` | Dropped `useExportType`; the `consistent-type-imports` check does not cover re-exports. |
| `suspicious` | Dropped `noApproximativeNumericConstant`, `noDuplicateParameters` as a lint rule, `noImplicitAnyLet`, `noOctalEscape`, `noRedundantUseStrict`, `noSuspiciousSemicolonInJsx` and `useGoogleFontDisplay`; syntax and type diagnostics are separate. |

### Native-rule compatibility

`project/semantic-elements` replaces Biome's JSX `useSemanticElements` rule.
It checks static roles with a native counterpart and accepts intentional status, image and composite-widget roles that Biome leaves alone.
The real CLI tests exercise both the expected diagnostics and the exceptions.
The independent `no-redundant-roles` check still handles roles already supplied by native elements.

`no-autofocus` checks DOM elements, not component props; `no-empty-interface` permits one parent interface; `no-inner-declarations` permits block-scoped functions.
The native JSX script-URL check stays enabled.
General string literals and script URL props passed through `React.createElement` are not checked by it.
The arrow callback rule permits named functions so autofix does not remove names used in React component traces.

The following Biome checks have no replacement with compatible behavior in the pinned Oxc version:

| Biome check | Lost automatic coverage |
| --- | --- |
| `useAriaPropsSupportedByRole` | Whether an otherwise valid ARIA attribute is supported by a specific role. Rules for unknown or malformed ARIA attributes and missing required attributes still run. Oxc's version rejects the global `aria-description` attribute. |
| `useFocusableInteractive` | Whether a keyboard stop reaches a control declared interactive. Tab index limits and the separate rules for inappropriate interactive roles still run. Oxc's version also requires focus on composite containers whose children own it. |
| `noNoninteractiveTabindex` | Whether a noninteractive element is assigned a keyboard tab stop. The prohibition on positive tab indices still runs. Oxc's version also checks conditional values and focusable splitters. |
| `noStaticElementInteractions` | Whether a static element receiving an interaction handler exposes appropriate semantics. Oxc's version also flags elements conditionally hidden from assistive technology. |
| `useKeyWithClickEvents` | Whether a click handler on a noninteractive element has a keyboard equivalent. Mouse-enter and mouse-leave keyboard equivalents remain checked separately. |
| `useMediaCaption` | Whether JSX audio or video needs a caption track. Oxc's version cannot recognize conditionally muted media; the existing caption and transcript behavior is unchanged. |

Keyboard and caption responsibilities still apply even when there is no matching lint check.

### Non-code rules

The old non-code inventory has 37 entries, including GraphQL checks and rules about Biome's own files, not just CSS and JSON.
None of the following entries is run by oxlint or by oxfmt's format check:

| Scope | Rules not carried forward |
| --- | --- |
| CSS | `useGenericFontNames`, `noImportantStyles`, `noInvalidDirectionInLinearGradient`, `noInvalidGridAreas`, `noInvalidPositionAtImportRule`, `noMissingVarFunction`, `noUnknownFunction`, `noUnknownMediaFeatureName`, `noUnknownProperty`, `noUnknownPseudoClass`, `noUnknownPseudoElement`, `noUnknownTypeSelector`, `noUnknownUnit`, `noUnmatchableAnbSelector`, `noDescendingSpecificity`, `noDeprecatedMediaType`, `noDuplicateAtImportRules`, `noDuplicateCustomProperties`, `noDuplicateFontNames`, `noDuplicateProperties`, `noDuplicateSelectorsKeyframeBlock`, `noEmptyBlock`, `noImportantInKeyframe`, `noShorthandPropertyOverrides` and `noUnknownAtRules`. |
| GraphQL and markup | `noDuplicateArgumentNames`, `noDuplicateAttributes`, `noDuplicateEnumValueNames`, `noDuplicateInputFieldNames`, `noDuplicateVariableNames`, `useGraphqlNamedOperations`, `useLoneAnonymousOperation`, `useDeprecatedReason` and `noDuplicateFields`. |
| Biome-specific configuration | `noBiomeFirstException`, `noQuickfixBiome` and `useBiomeIgnoreFolder` no longer apply. |

CSS formatting and the repository's `logical-css`, `scroll-bars` and `root-has` checks still run; they do not replace CSS semantic lint.
JSON formatting still runs, and the duplicate-key check covers decoded names within each object, including nested objects.
