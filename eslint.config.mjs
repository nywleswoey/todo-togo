import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";
import tseslint from "typescript-eslint";

// Replaces the removed `next lint`. `next/core-web-vitals` + `next/typescript`
// are the rules `next lint` applied by default; ported to flat config so
// `npm run lint` (`eslint`) runs non-interactively in CI.
//
// As of eslint-config-next 16 these ship as native flat-config arrays, so they
// are spread directly. Routing them through `FlatCompat` instead throws
// "Converting circular structure to JSON".
const eslintConfig = [
  ...nextCoreWebVitals,
  ...nextTypescript,
  // Type-aware rules need the TypeScript program, so they run only on files
  // tsconfig includes. The no-unsafe-* rules are the ones that catch
  // untyped values (JSON, env, DB rows) leaking past the boundary.
  ...tseslint.config({
    files: ["**/*.{ts,tsx}"],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-unsafe-argument": "error",
      "@typescript-eslint/no-unsafe-assignment": "error",
      "@typescript-eslint/no-unsafe-call": "error",
      "@typescript-eslint/no-unsafe-member-access": "error",
      "@typescript-eslint/no-unsafe-return": "error",
    },
  }),
  { linterOptions: { reportUnusedDisableDirectives: "error" } },
];

export default eslintConfig;
