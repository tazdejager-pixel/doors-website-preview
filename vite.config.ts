import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";

// Content security policy: the only places a page may load from or send to. Written into every page
// at build. The dev server is left out because its hot reload needs inline scripts. A listing photo
// or video on a new host shows blank until that host is added here.
const SUPABASE = "https://stgpdnxengnhsliqwavh.supabase.co";
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  // Inline styles are needed: the prerendered pages and the pop-up components carry them.
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  // cloudfront and gtv-videos-bucket are where two older listings keep their photos and videos.
  `img-src 'self' data: ${SUPABASE} https://d64gsuwffb70l.cloudfront.net`,
  `media-src 'self' ${SUPABASE} https://commondatastorage.googleapis.com/gtv-videos-bucket/`,
  `connect-src ${SUPABASE}`,
  "form-action 'self'",
  "base-uri 'none'",
].join("; ");

const contentSecurityPolicy = (): Plugin => ({
  name: "doors-content-security-policy",
  apply: "build",
  transformIndexHtml(html) {
    const charset = /<meta charset="UTF-8" \/>/;
    if (!charset.test(html)) throw new Error("index.html: no charset tag to place the security policy after.");
    return html.replace(charset, (tag) => `${tag}\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`);
  },
});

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
    react(),
    contentSecurityPolicy(),
  ].filter(Boolean),
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
}));
