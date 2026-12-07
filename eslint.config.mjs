// @ts-check
import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/.next/**",
      "**/.astro/**",
      "**/out/**",
      "**/next-env.d.ts",
      "**/.turbo/**",
      "**/coverage/**",
      "**/node_modules/**",
      // Staged third-party app builds copied into the demo by prepare-embeds.
      "oss/apps/demo/public/dashboard/**",
      "oss/apps/demo/public/playground/**",
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/consistent-type-imports": "error",
    },
  },
  {
    // These end up in the script-tag bundles. esbuild can't shake the `z` object, so a single import of
    // it adds all of Zod with every translation of its messages, about 350 KB.
    files: ["oss/packages/{schema,sdk-core,replay}/src/**/*.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "ImportDeclaration[source.value='zod'][importKind!='type'] > :matches(ImportSpecifier[imported.name='z'], ImportDefaultSpecifier)",
          message: 'Use `import * as z from "zod"`, which can be tree-shaken.',
        },
      ],
    },
  },
  {
    // Build/tooling config files run in Node and may read `process.env`.
    files: ["**/*.config.{js,cjs,mjs}"],
    languageOptions: { globals: { process: "readonly" } },
  },
  {
    // Node-run scripts and standalone server bins (not bundled for the browser).
    files: [
      "**/server/**/*.{js,cjs,mjs}",
      "**/scripts/**/*.{js,cjs,mjs}",
      // Brand/asset generators (run with plain `node`, never bundled).
      "docs/design/**/*.{js,cjs,mjs}",
    ],
    languageOptions: {
      globals: {
        process: "readonly",
        console: "readonly",
        URL: "readonly",
        setTimeout: "readonly",
        setInterval: "readonly",
        clearTimeout: "readonly",
        clearInterval: "readonly",
        Buffer: "readonly",
      },
    },
  },
);
