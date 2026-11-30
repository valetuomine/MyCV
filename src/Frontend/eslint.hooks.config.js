import js from "@eslint/js"
import globals from "globals"
import sonarjs from "eslint-plugin-sonarjs"
import unicorn from "eslint-plugin-unicorn"
import tseslint from "typescript-eslint"
import { defineConfig } from "eslint/config"

/**
 * ESLint config for the Node scripts (`.mjs`) and TSX plugin hooks under `.claude/` (the folders that `lint:hooks` lists). It reuses the Sonar rules of the frontend, such as
 * S3776 (cognitive complexity), so that these scripts fail `npm run lint:hooks` for the same findings as the frontend.
 * The config lives here because the Sonar plugin is installed in this package.
 * Three unicorn rules cover Sonar findings that the editor reports but the type-less Sonar rules miss here: `prefer-string-raw` (S7780),
 * `no-array-sort` (S4043, use `toSorted`) and `require-array-sort-compare` (S2871).
 */
export default defineConfig(
  {
    extends: [js.configs.recommended, sonarjs.configs.recommended],
    files: ["**/*.{mjs,tsx}"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: globals.node,
    },
    plugins: { unicorn },
    rules: {
      "no-unused-expressions": "error",
      "sonarjs/prefer-regexp-exec": "error",
      "unicorn/prefer-string-replace-all": "error",
      "unicorn/prefer-string-raw": "error",
      "unicorn/no-array-sort": "error",
      "unicorn/require-array-sort-compare": "error",
    },
  },
  {
    files: ["**/*.tsx"],
    languageOptions: { parser: tseslint.parser },
  },
)
