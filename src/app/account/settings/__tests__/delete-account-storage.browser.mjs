import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright";

const account = "a1123456-1234-1234-1234-123456789abc";
const draftText = "Unpublished changes in a shared workspace";
const draftKey = "texttext:workspace-draft:v1:shared-workspace:unsaved-post";
const fixture = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `
      import { createRoot } from "react-dom/client";
      import { DeleteAccount } from "./src/app/account/settings/DeleteAccount";
      import { persistWorkspaceDraft, readPersistedWorkspaceDraft } from "./src/lib/pool/storage";

      window.seedDraft = () => persistWorkspaceDraft({
        blogId: "shared-workspace",
        postId: "unsaved-post",
        draft: { body: ${JSON.stringify(draftText)} },
        key: "shared-workspace:unsaved-post",
        persistedAt: new Date().toISOString(),
      });
      window.readDraft = () => readPersistedWorkspaceDraft("shared-workspace", "unsaved-post");
      if (location.pathname !== "/goodbye") {
        createRoot(document.querySelector("#root")).render(<DeleteAccount accountId="${account}" />);
      }
    `,
  },
  bundle: true,
  write: false,
  jsx: "automatic",
  plugins: [{
    name: "standalone-settings",
    setup(builder) {
      builder.onResolve({ filter: /^@\/components\/keyboard\/CommandLayer$/ }, () => ({
        path: "command-layer",
        namespace: "standalone-settings",
      }));
      builder.onLoad({ filter: /.*/, namespace: "standalone-settings" }, () => ({
        contents: "export function useEscapeLayer() {}",
      }));
    },
  }],
});

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const confirmations = [];
  await page.route("https://texttext.test/**", route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname !== "/api/account") {
      return route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="root"></div>' });
    }
    if (request.method() === "POST") {
      confirmations.push(request.postDataJSON());
      return route.fulfill({ json: { ok: true, complete: true } });
    }
    return route.fulfill({ json: {
      email: "writer@example.test",
      workspaceName: "Owned workspace",
      workspaceCount: 1,
      documents: 1,
      confirmationPhrase: "writer@example.test",
    } });
  });

  await page.goto("https://texttext.test/account/settings");
  await page.addScriptTag({ content: fixture.outputFiles[0].text });
  await page.evaluate(() => window.seedDraft());
  assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).draft.body, draftKey), draftText);

  await page.getByRole("button", { name: "Delete account", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: "Delete your account?" });
  await dialog.getByRole("textbox").fill("writer@example.test");
  await dialog.getByRole("button", { name: "Delete account", exact: true }).click();
  await page.waitForURL("https://texttext.test/goodbye");
  assert.deepEqual(confirmations, [{
    operation: "delete-account",
    confirmation: "writer@example.test",
    account,
  }]);

  await page.addScriptTag({ content: fixture.outputFiles[0].text });
  const localDraft = await page.evaluate(key => localStorage.getItem(key), draftKey);
  assert.ok(localDraft, "successful deletion must retain the unrelated local draft");
  assert.equal(JSON.parse(localDraft).draft.body, draftText);
  // Remove the test's localStorage copy to verify the independently stored draft.
  await page.evaluate(key => localStorage.removeItem(key), draftKey);
  assert.equal((await page.evaluate(() => window.readDraft()))?.draft.body, draftText);
  console.log("Mocked deletion preserved the unrelated draft in localStorage and IndexedDB.");
} finally {
  await browser.close();
}
