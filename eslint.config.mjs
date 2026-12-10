import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = [
  ...nextVitals,
  ...nextTs,
  {
    ignores: [".next/**", "out/**", ".local-data/**", "playwright-report/**", "test-results/**"],
    rules: {
      "@next/next/no-img-element": "off",
    },
  },
];

export default eslintConfig;
