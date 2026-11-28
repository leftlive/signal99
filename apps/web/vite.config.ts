import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      // Dev only: the console talks same-origin; Vite forwards /api to Hono.
      "/api": "http://localhost:8787",
      "/evidence": "http://localhost:8787",
    },
  },
});
