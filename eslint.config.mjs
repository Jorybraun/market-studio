import { defineConfig, globalIgnores } from "eslint/config";
import next from "eslint-config-next/core-web-vitals";
import typescript from "eslint-config-next/typescript";
import prettier from "eslint-config-prettier/flat";

export default defineConfig([
  ...next,
  ...typescript,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { ignoreRestSiblings: true },
      ],
    },
  },
  prettier,
  globalIgnores([
    ".studio/**",
    "test-results/**",
    "playwright-report/**",
    "app/.well-known/**",
    ".workflow-data/**",
  ]),
]);
