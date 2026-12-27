import { defineConfig, normalizePath } from "vite";
import { fileURLToPath } from "node:url";

const root = normalizePath(fileURLToPath(new URL(".", import.meta.url)));

export default defineConfig({
  server: {
    fs: {
      deny: ["**/.env", "**/.env.*", "**/*.{crt,pem}", "**/.git/**", root + "dados/**",
        "**/save/**", "**/.credencias/**", "**/.tmp/**", "**/sf-backup-*.json"],
    },
  },
});
