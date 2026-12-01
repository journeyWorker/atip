import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "atip-site",
    compatibilityDate: "2026-10-23",
    domains: ["atip.chorok.dev"],
    workersDev: false,
  },
});
