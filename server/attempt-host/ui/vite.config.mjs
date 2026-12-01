import { fileURLToPath } from "node:url";

const installed = new URL("../../../vendor/t3/effect-codex-app-server/", import.meta.url);
const path = (name) => fileURLToPath(new URL(name, installed));

export default {
  root: fileURLToPath(new URL("./", import.meta.url)),
  base: "./",
  oxc: { jsx: { runtime: "automatic" } },
  resolve: {
    alias: {
      react: path("node_modules/react"),
      "react-dom": path("node_modules/react-dom"),
      "gt-react": path("approval/web/translation-fixture.ts"),
      "@t3tools/contracts": path("approval/contracts/index.ts"),
    },
  },
};
