import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The React UI lives in src/web. During `npm run dev`, Vite serves it on
// 127.0.0.1:5173 and forwards /api and /auth requests to the Express server on
// 127.0.0.1:8888. In production (`npm run build && npm start`) the Express
// server serves the built files from dist/web itself, so only one port is used.
//
// Spotify no longer accepts "localhost" in redirect URIs; we therefore bind
// everything to the explicit loopback IP 127.0.0.1.
export default defineConfig({
  root: "src/web",
  plugins: [react()],
  build: { outDir: "../../dist/web", emptyOutDir: true },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    // A regex (keys starting with ^) so that only /api/... and /auth/... are
    // forwarded, not source files whose names merely start with "api".
    proxy: {
      "^/(api|auth)/": "http://127.0.0.1:8888",
    },
  },
  test: { root: ".", include: ["test/**/*.test.ts"] },
} as never);
