// @ts-check
import js from "@eslint/js";
import sonarjs from "eslint-plugin-sonarjs";
import tseslint from "typescript-eslint";

export default tseslint.config(
  // src/admin/generated is written by scripts/assets.mjs (the marbled paper and the fonts).
  { ignores: ["node_modules", ".wrangler", "worker-configuration.d.ts", "src/admin/generated"] },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  // SonarQube's own rules for JavaScript and TypeScript, so that its quality gate holds no surprise.
  sonarjs.configs.recommended,
  {
    languageOptions: {
      parserOptions: { projectService: { allowDefaultProject: ["eslint.config.js", "vitest.config.ts", "scripts/*.mjs"] }, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
      // As in SonarQube's profile: a function a reader can hold in their head.
      "sonarjs/cognitive-complexity": ["error", 15],
      "@typescript-eslint/no-unnecessary-condition": "off",
      // Escaping is Hono JSX's job: nothing may bypass it.
      "no-restricted-imports": ["error", { paths: [{ name: "hono/html", message: "Raw HTML bypasses escaping; use JSX." }] }],
      "no-restricted-syntax": [
        "error",
        { selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']", message: "Raw HTML bypasses escaping." },
        { selector: "CallExpression[callee.name='raw']", message: "Raw HTML bypasses escaping." },
        { selector: "BinaryExpression[operator=/^[!=]==?$/] > MemberExpression[property.name=/^(key_hash|hash)$/]", message: "Compare secrets with keyMatches (constant time)." },
      ],
    },
  },
  {
    files: ["test/**"],
    rules: {
      "@typescript-eslint/no-non-null-assertion": "off",
      "@typescript-eslint/require-await": "off",
    },
  },
  { files: ["eslint.config.js", "vitest.config.ts", "scripts/*.mjs"], ...tseslint.configs.disableTypeChecked },
  { files: ["scripts/*.mjs"], languageOptions: { globals: { process: "readonly", console: "readonly" } } },
);
