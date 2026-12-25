import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: {
    // The lazy-loaded simulator chunk (engine-*.js) bundles the world 1:110m
    // and RM TopoJSON layers (~200 KB, without the OSM street extract).
    chunkSizeWarningLimit: 3000,
  },
});
