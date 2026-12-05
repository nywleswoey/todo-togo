## Engineering practices

1. Make the smallest change that solves the problem. Delete dead code before adding new code. Checked by `npm run knip`.
2. Settle the data shape and types before writing logic.
3. Make illegal states unrepresentable. Give values that share a primitive type but mean different things their own types. Checked by `npm run typecheck` (strict).
4. Parse outside data once at the boundary into typed models, then trust those types inside. Outside data includes requests, JSON, environment, config and database rows. Checked by `npm run lint` (`no-unsafe-*`).
5. Keep domain rules in one structure, such as a table, enum or state machine, not in scattered conditionals.
6. Inline wrappers that have one caller. Keep mutable state in the narrowest scope.
7. When replacing an internal API, move every caller and delete the old one in the same change. Add no compatibility layer. Checked by `npm run knip` (unused exports).
8. Make scripts, jobs and migrations safe to run again after a partial run.
9. Fix a bug where the system first went wrong. Add a guard only when the state it handles is legitimate.
10. After two fixes built on one assumption fail, test that assumption directly before writing a third.
11. For bulk or repeated edits, write a script or codemod instead of editing by hand.
12. Before optimizing, record a baseline. Change one thing at a time and report the numbers before and after.
13. Before trusting a measured number, repeat the run. Rule out that it measured something other than the change.
14. When the same mistake recurs, prevent it with a type, lint, test or script, not another written rule.

Distilled from pstack by Lauren Tan (MIT)
