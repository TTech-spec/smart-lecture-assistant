// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - tanstackStart, viteReact, tailwindcss, tsConfigPaths, nitro (build-only using cloudflare as a default target),
//     componentTagger (dev-only), VITE_* env injection, @ path alias, React/TanStack dedupe,
//     error logger plugins, and sandbox detection (port/host/strictPort).
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { defineConfig } from "@lovable.dev/vite-tanstack-config";
import { VitePWA } from "vite-plugin-pwa";
import { fileURLToPath } from "node:url";

// Apple-style icons everywhere: imports of "lucide-react" load our own icon
// file instead (src/components/icons/apple-icons.tsx, same names).
const appleIcons = fileURLToPath(new URL("./src/components/icons/apple-icons.tsx", import.meta.url));

export default defineConfig({
  vite: {
    resolve: { alias: [{ find: /^lucide-react$/, replacement: appleIcons }] },
  },
  // Vercel: give server calls up to 60 s (the free AI can be slow to answer)
  // (passed straight through to Nitro; the typed list just doesn't name it)
  nitro: { vercel: { functions: { maxDuration: 60 } } } as unknown as { preset?: string },
  tanstackStart: {
    // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
    // nitro/vite builds from this
    server: { entry: "server" },
  },
  plugins: [
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icon-192.png", "icon-512.png"],
      manifest: {
        name: "Attendly — Smart Lecture Assistant",
        short_name: "Attendly",
        description: "GPS-verified class attendance and online tests for students and lecturers.",
        start_url: "/",
        display: "standalone",
        orientation: "portrait",
        background_color: "#ffffff",
        theme_color: "#12b886",
        icons: [
          {
            src: "/icon-192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any maskable",
          },
          {
            src: "/icon-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any maskable",
          },
        ],
      },
      workbox: {
        // Cache app shell and assets
        globPatterns: ["**/*.{js,css,html,ico,png,svg,woff2}"],
        // This app renders pages on the server: there is no index.html to fall
        // back to, so let every page load go to the network as normal.
        navigateFallback: null,
        // Phone notifications: show a notice when the server wakes this phone
        importScripts: ["/push-sw.js"],
        // Face-check files (6.5 MB): download once, then load from the phone
        runtimeCaching: [{
          urlPattern: ({ url }) => url.pathname.startsWith("/models/"),
          handler: "CacheFirst",
          options: { cacheName: "face-models", expiration: { maxEntries: 20, maxAgeSeconds: 60 * 60 * 24 * 90 } },
        }],
      },
      devOptions: {
        // Off in development: the production build makes the real service worker
        enabled: false,
      },
    }),
  ],
});
