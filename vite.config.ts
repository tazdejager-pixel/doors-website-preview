import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  // Base path. Defaults to "/" (root domain). The temporary GitHub Pages preview
  // builds with VITE_BASE=/doors-website-preview/ so assets resolve under the subpath.
  base: process.env.VITE_BASE || "/",
  server: {
    // This computer only: Vite 5 has known flaws when its dev server is open to the network.
    host: "localhost",
    port: 8080,
  },
  plugins: [
    react()
  ].filter(Boolean),
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
}));
