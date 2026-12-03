import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  oxc: { jsx: { runtime: "automatic" } },
  resolve: {
    alias: {
      "gt-react": fileURLToPath(new URL("./approval/web/translation-fixture.ts", import.meta.url)),
      "@t3tools/contracts": fileURLToPath(new URL("./approval/contracts/index.ts", import.meta.url)),
      "@t3tools/provider-core/server/ProviderAdapter": fileURLToPath(
        new URL("./approval/ProviderSessionManager.ts", import.meta.url),
      ),
    },
  },
});
