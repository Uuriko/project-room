import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import base from "./vite.config.mjs";

const destination = new URL("../../../web/request-preview/", import.meta.url);
const donor = new URL("../../../vendor/buzz/composer/", import.meta.url);
const buzzReading = new URL("../../../vendor/buzz/reading-position/", import.meta.url);
const t3 = new URL("../../../vendor/t3/review/", import.meta.url);
const diffParser = new URL("../../../third_party/buzz-diffs/", import.meta.url);

export default {
  ...base,
  plugins: [{
    name: "request-preview-donor-notices",
    writeBundle(_options, bundle) {
      // The generated picker includes indented blank lines in dependency CSS.
      const picker = bundle["ReviewFilePicker.js"];
      if (picker?.type === "chunk") {
        const path = new URL(picker.fileName, destination);
        writeFileSync(path, picker.code.replace(/^[ \t]+$/gm, ""));
      }
      const readDonor = file => readFileSync(new URL(file, donor), "utf8");
      const notice = ["\n## Block Buzz App (Apache-2.0)\n", readFileSync(new URL("NOTICE.md", buzzReading), "utf8"), readDonor("LICENSE"),
        "\n## Tabler Icons (MIT)\n", readDonor("LICENSE.tabler"),
        "\n## T3 Code review helpers (MIT)\n", readFileSync(new URL("LICENSE", t3), "utf8"),
        "\n## Buzz App diff helper and bundled parser\n",
        ...["NOTICE", "LICENSE", "LICENSE.gitdiff-parser"].map(file => readFileSync(new URL(file, diffParser), "utf8"))];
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
