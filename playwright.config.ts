import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/g3",
  testMatch: "*.spec.ts",
  workers: 1,
  timeout: 150_000,
  expect: { timeout: 15_000 },
  reporter: "line",
  use: {
    baseURL: process.env.G3_BASE_URL,
    browserName: "chromium",
    viewport: { width: 1280, height: 900 },
    actionTimeout: 12_000,
    trace: "off",
    screenshot: "off",
    video: "off",
  },
});
