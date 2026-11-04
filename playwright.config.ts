import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests/browser",
  workers: 1,
  use: { baseURL: "http://127.0.0.1:3317", trace: "retain-on-failure", launchOptions: { args: ["--disable-dev-shm-usage"] } },
  webServer: {
    command: "npm run start -- --hostname 127.0.0.1 --port 3317",
    url: "http://127.0.0.1:3317/getting-started",
    env: { STORAGE_ROOT: "/tmp/stlhub-guided-browser", OLLAMA_BASE_URL: "http://127.0.0.1:9/v1", VLM_ENDPOINTS: "http://127.0.0.1:9", STL_HUB_KEY: "", OPENAI_KEY: "" },
    reuseExistingServer: false,
  },
});
