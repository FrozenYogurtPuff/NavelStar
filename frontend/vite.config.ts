import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      // The work is served by the local backend, started against one package:
      //   python3 -m backend <包>.navelstar --port 8000
      // Proxied rather than called cross-origin so the browser sees one origin
      // and the app never has to know the port. Override with VITE_API_BASE.
      "/api": {
        target: process.env.VITE_API_TARGET ?? "http://127.0.0.1:8000",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ""),
        configure: (proxy) => {
          // Left alone, a dev proxy answers 500 when nothing is listening,
          // which reads to the app as a broken server rather than an absent
          // one. 503 lets the shell say "start the backend" instead.
          proxy.on("error", (error, _request, response) => {
            if (!("writeHead" in response) || response.headersSent) return;
            response.writeHead(503, { "Content-Type": "application/json" });
            response.end(
              JSON.stringify({
                error: "backend_unreachable",
                detail: error.message,
              }),
            );
          });
        },
      },
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test-setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    css: false,
  },
});
