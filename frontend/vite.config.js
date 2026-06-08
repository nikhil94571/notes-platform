import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Dev server proxies /api → the running backend so fetch('/api/...') works.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api": {
        target: "http://localhost:8787",
        changeOrigin: true,
      },
    },
  },
});
