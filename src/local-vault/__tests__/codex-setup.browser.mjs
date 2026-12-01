import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright";

const bundle = await build({
  stdin: {
    contents: `
      import { createRoot } from "react-dom/client";
      import { CodexMemorySetup } from "./src/components/CodexMemorySetup";
      window.setup = { copied: [], enabled: 0, clipboard: true, allow: true };
      Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => {
        if (!window.setup.clipboard) throw Error("Permission denied");
        window.setup.copied.push(text);
      } } });
      const root = createRoot(document.getElementById("root"));
      window.renderSetup = (enabled, key) => root.render(<CodexMemorySetup key={key}
        memoryEnabled={enabled} enableAction={async () => {
          if (!window.setup.allow) throw Error("Account changed");
          window.setup.enabled++;
        }} />);
      window.renderSetup(false, "initial");
    `,
    resolveDir: process.cwd(), loader: "tsx",
  },
  bundle: true, write: false, jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' },
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 680 } });
  await page.setContent('<main id="root"></main>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const [command, hostedCommand] = await page.locator("pre code").allTextContents();
  assert.match(command, /^codex plugin marketplace add tetrisgm\/TextText && codex plugin add texttext@texttext && \/usr\/bin\/open 'texttext-app:\/\/setup-codex'$/);
  assert.deepEqual(await page.evaluate(() => window.setup), { copied: [], enabled: 0, clipboard: true, allow: true });
  await page.getByRole("button", { name: "Enable project memory and copy Codex setup" }).click();
  await page.getByRole("status").filter({ hasText: "review the hook in Codex" }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.setup.copied), [command]);
  assert.equal(await page.evaluate(() => window.setup.enabled), 1);
  assert.equal(hostedCommand, "codex plugin marketplace add tetrisgm/TextText && codex plugin add texttext@texttext && codex mcp login texttext");
  await page.evaluate(() => window.renderSetup(false, "hosted"));
  await page.getByRole("button", { name: "Enable project memory and copy hosted Codex setup" }).click();
  await page.getByRole("status").filter({ hasText: "authorize TextText" }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.setup.copied), [command, hostedCommand]);
  assert.equal(await page.evaluate(() => window.setup.enabled), 2);
  await page.evaluate(() => window.renderSetup(true, "hosted-enabled"));
  await page.getByRole("button", { name: "Copy hosted Codex setup command" }).click();
  await page.getByRole("status").filter({ hasText: "authorize TextText" }).waitFor();
  assert.equal(await page.evaluate(() => window.setup.enabled), 2);
  await page.evaluate(() => { window.setup.clipboard = false; window.renderSetup(false, "denied"); });
  await page.getByRole("button", { name: "Enable project memory and copy Codex setup" }).click();
  await page.getByRole("status").filter({ hasText: "Select the command" }).waitFor();
  assert.equal(await page.evaluate(() => window.setup.enabled), 3);
  await page.evaluate(() => { window.setup.allow = false; window.renderSetup(false, "lost-session"); });
  await page.getByRole("button", { name: "Enable project memory and copy Codex setup" }).click();
  await page.getByRole("status").filter({ hasText: "Could not enable" }).waitFor();
  assert.equal(await page.evaluate(() => window.setup.enabled), 3);
  console.log("PASS explicit Codex setup, clipboard fallback and failed account consent.");
} finally {
  await browser.close();
}
