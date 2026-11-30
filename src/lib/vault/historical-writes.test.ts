import { afterEach, expect, it, vi } from "vitest";
import { historicalContentWriteResponse } from "./historical-writes";

afterEach(() => vi.unstubAllEnvs());
it("rejects historical content mutations for configured file deployments", async () => {
  vi.stubEnv("TEXTTEXT_VAULT_ROOT", "/var/lib/texttext/vault");
  const result = historicalContentWriteResponse();
  expect(result?.status).toBe(410);
  expect((await result?.json()).error).toContain("current TextText CLI");
  vi.stubEnv("TEXTTEXT_VAULT_ROOT", "");
  expect(historicalContentWriteResponse()).toBeNull();
});
