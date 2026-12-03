import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import base from "./vite.config.mjs";

const destination = new URL("../../../web/request-preview/", import.meta.url);
const donor = new URL("../../../vendor/buzz/composer/", import.meta.url);

export default {
  ...base,
  plugins: [{
    name: "request-preview-donor-notices",
    writeBundle() {
      const readDonor = file => readFileSync(new URL(file, donor), "utf8");
      const notice = ["\n## Block Buzz App (Apache-2.0)\n", readDonor("NOTICE.md"), readDonor("LICENSE"),
        "\n## Tabler Icons (MIT)\n", readDonor("LICENSE.tabler")];
      appendFileSync(new URL("DEPENDENCY-LICENSES.md", destination), notice.join("\n"));
    },
  }],
  build: {
    outDir: fileURLToPath(destination),
    emptyOutDir: true,
    cssCodeSplit: false,
    license: { fileName: "DEPENDENCY-LICENSES.md" },
    rolldownOptions: {
      input: fileURLToPath(new URL("./preview.html", import.meta.url)),
      output: { entryFileNames: "preview.js", chunkFileNames: "[name].js", assetFileNames: "preview[extname]" },
    },
  },
};
