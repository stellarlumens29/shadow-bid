import { defineConfig } from "vite";

export default defineConfig({
  // Static hosting (GitHub Pages / any static host). Base is relative so the
  // build works from any path.
  base: "./",
  build: {
    outDir: "dist",
    target: "es2020",
  },
});
