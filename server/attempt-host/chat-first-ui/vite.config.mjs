import { fileURLToPath } from "node:url";
import attemptUI from "../ui/vite.config.mjs";

export default {
  ...attemptUI,
  root: fileURLToPath(new URL("./", import.meta.url)),
};
