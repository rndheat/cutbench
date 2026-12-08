import path from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const workspace = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: path.join(workspace, "desktop"),
  base: "./",
  publicDir: path.join(workspace, "desktop/public"),
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": path.join(workspace, "src") },
  },
  build: {
    outDir: path.join(workspace, "desktop/dist"),
    emptyOutDir: true,
  },
});
