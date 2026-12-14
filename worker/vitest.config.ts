/**
 * vitest.config.ts — exclusion des artefacts de build (dist/) et du
 * scratch (.tmp/) : sinon vitest ramasse dist/test/*.test.js (tests
 * compilés, imports .js cassés) en plus des sources.
 */
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    exclude: ["dist", ".tmp", "node_modules"],
  },
});