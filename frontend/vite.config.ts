import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ".", "TRACKJOB_DEV_");
  const web = env.TRACKJOB_DEV_WEB || "http://127.0.0.1:8000";
  const vault = env.TRACKJOB_DEV_VAULT || "http://127.0.0.1:8001";
  // Preserve the browser Host so each API can enforce its existing same-origin checks.
  const workbenchProxy = { target: web, changeOrigin: false };
  return {
    plugins: [react()],
    server: {
      proxy: {
        "/api": workbenchProxy,
        "/local-library": workbenchProxy,
        "/local/v1": { target: vault, changeOrigin: false },
      },
    },
    build: {
      outDir: "dist",
      rollupOptions: { input: { main: "index.html", profile: "profile.html" } },
    },
  };
});
