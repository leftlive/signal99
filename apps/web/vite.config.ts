import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss()],
  ...(mode === "pages" && {
    base: "/signal99/",
    build: {
      outDir: "dist-pages",
      rollupOptions: {
        input: fileURLToPath(new URL("./showcase/index.html", import.meta.url)),
      },
    },
  }),
  server: {
    port: 5173,
    proxy: {
      // Dev only: the console talks same-origin; Vite forwards /api to Hono.
      "/api": "http://localhost:8787",
      "/evidence": "http://localhost:8787",
    },
  },
}));
