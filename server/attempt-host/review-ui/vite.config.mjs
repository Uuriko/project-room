import { fileURLToPath } from "node:url";

const project = new URL("../../../", import.meta.url);
const installed = new URL("vendor/t3/effect-codex-app-server/node_modules/", project);
const dependency = name => fileURLToPath(new URL(name, installed));

export default {
  root: fileURLToPath(project),
  oxc: { jsx: { runtime: "automatic" } },
  resolve: {
    alias: {
      react: dependency("react"),
      "react-dom": dependency("react-dom"),
      vitest: dependency("vitest"),
    },
  },
  test: {
    include: [
      "server/attempt-host/review-ui/*.test.tsx",
      "vendor/t3/review/*.test.ts",
    ],
  },
};
