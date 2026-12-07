import js from "@eslint/js"
import globals from "globals"
import sonarjs from "eslint-plugin-sonarjs"
import unicorn from "eslint-plugin-unicorn"
import tseslint from "typescript-eslint"
import { defineConfig } from "eslint/config"

/**
 * ESLint config for the Node scripts (`.mjs`) and the plugin hooks and tests (`.ts` and `.tsx`) under `.claude/` (the folders that `lint:hooks` lists). It reuses the Sonar rules of the frontend, such as
 * S3776 (cognitive complexity), so that these scripts fail `npm run lint:hooks` for the same findings as the frontend.
 * The config lives here because the Sonar plugin is installed in this package.
 * Three unicorn rules cover Sonar findings that the editor reports but the type-less Sonar rules miss here: `prefer-string-raw` (S7780),
 * `no-array-sort` (S4043, use `toSorted`) and `require-array-sort-compare` (S2871).
 * `@typescript-eslint/prefer-optional-chain` (S6582) needs type information, so `tsconfig.hooks.json` lists the linted folders with `allowJs`.
 * `@typescript-eslint/await-thenable` (S4123) needs the same type information, including the plugin type snapshot `.claude/plugin-types/`.
 * `sonarjs/no-os-command-from-path` (S4036) is named although the recommended set holds it, so that the rule stays on if that set changes.
 * `unicorn/catch-error-name` (S7718) wants the first parameter of a `catch` clause or a `.catch()` handler to be named like an error.
 * `src/Frontend/scripts` is linted with this config too.
 * That file excludes `*.d.mts`: with a wildcard include TypeScript prefers `core.d.mts` over `core.mjs`, drops `core.mjs` from the program and lint fails with a parsing error.
 * `sonarjs/cognitive-complexity` uses 12 instead of the plugin default 15: in US 247 SonarLint in the editor reported one function (complexity 18) that the plugin did not report.
 * The cause was not reproduced, so 12 is a stricter compromise.
 */
export default defineConfig({
  extends: [js.configs.recommended, sonarjs.configs.recommended],
  files: ["**/*.{mjs,ts,tsx}"],
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: {
      project: "./tsconfig.hooks.json",
      tsconfigRootDir: import.meta.dirname,
    },
    sourceType: "module",
    globals: globals.node,
  },
  plugins: { unicorn, "@typescript-eslint": tseslint.plugin },
  rules: {
    "no-unused-expressions": "error",
    "@typescript-eslint/await-thenable": "error",
    "sonarjs/no-os-command-from-path": "error",
    "sonarjs/cognitive-complexity": ["error", 12],
    "@typescript-eslint/prefer-optional-chain": "error",
    "sonarjs/prefer-regexp-exec": "error",
    "unicorn/prefer-string-replace-all": "error",
    "unicorn/prefer-string-raw": "error",
    "unicorn/no-array-sort": "error",
    "unicorn/require-array-sort-compare": "error",
    "unicorn/catch-error-name": "error",
  },
})
