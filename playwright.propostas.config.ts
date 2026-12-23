import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

/** O app já está em Docker junto do renderer; não sobe next start no host. */
export default defineConfig({
  ...base,
  testMatch: "propostas-layout-html.spec.ts",
  workers: 1,
  webServer: undefined,
});
