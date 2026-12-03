import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import base from "./vite.config.mjs";

const destination = new URL("../../../web/room-code-review/", import.meta.url);
const source = new URL("../../../", import.meta.url);
const notices = [
  "vendor/t3/review/LICENSE",
  "third_party/buzz-diffs/NOTICE",
  "third_party/buzz-diffs/LICENSE",
  "third_party/buzz-diffs/LICENSE.gitdiff-parser",
];

export default {
  ...base,
  plugins: [{
    name: "room-code-review-donor-notices",
    writeBundle(_options, bundle) {
      const picker = bundle["ReviewFilePicker.js"];
      if (picker?.type === "chunk") {
        writeFileSync(new URL(picker.fileName, destination), picker.code.replace(/^[ \t]+$/gm, ""));
      }
      const licensing = notices.map(file => `\n## ${file}\n\n${readFileSync(new URL(file, source), "utf8")}`);
      const licenseFile = new URL("DEPENDENCY-LICENSES.md", destination);
      const allLicenses = readFileSync(licenseFile, "utf8") + licensing.join("\n");
      writeFileSync(licenseFile, allLicenses.replace(/\r\n/g, "\n"));
    },
  }],
  build: {
    outDir: fileURLToPath(destination),
    emptyOutDir: true,
    cssCodeSplit: false,
    license: { fileName: "DEPENDENCY-LICENSES.md" },
    rolldownOptions: {
      preserveEntrySignatures: "strict",
      input: {
        review: fileURLToPath(new URL("./room-code-review.tsx", import.meta.url)),
        ReviewFilePicker: fileURLToPath(new URL("../review-ui/ReviewFilePicker.tsx", import.meta.url)),
      },
      output: { format: "es", codeSplitting: true, entryFileNames: "[name].js", chunkFileNames: "[name].js", assetFileNames: "review[extname]" },
    },
  },
};
