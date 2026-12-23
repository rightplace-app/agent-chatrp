// Test-only resolution: one React for the page and the linked packages it imports.
import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { setupFiles: ["tests/patience.ts"], testTimeout: 30_000, server: { deps: { inline: [/@radix-ui/] } } },
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: {
      react: path.resolve(__dirname, "node_modules/react"),
      "react-dom": path.resolve(__dirname, "node_modules/react-dom"),
    },
  },
});
