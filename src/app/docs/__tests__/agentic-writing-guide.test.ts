import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const recipesSource = readFileSync(
  new URL("../recipes/page.tsx", import.meta.url),
  "utf8",
);
const navigationSource = readFileSync(
  new URL("../../../components/docs/DocsNavigation.tsx", import.meta.url),
  "utf8",
);
const aiSource = readFileSync(
  new URL("../ai/page.tsx", import.meta.url),
  "utf8",
);
const compactAiSource = aiSource.replace(/\s+/g, " ");
const copyButtonSource = readFileSync(
  new URL("../../../components/docs/PromptCopyButton.tsx", import.meta.url),
  "utf8",
);
const connectPanelSource = readFileSync(
  new URL("../../../components/ConnectPanel.tsx", import.meta.url),
  "utf8",
);
const connectPageSource = readFileSync(
  new URL("../../connect/page.tsx", import.meta.url),
  "utf8",
);
const settingsSource = readFileSync(
  new URL(
    "../../../components/workspace/AiConnectionSettings.tsx",
    import.meta.url,
  ),
  "utf8",
);
const mcpConnectionsSource = readFileSync(
  new URL("../../../components/workspace/McpConnections.tsx", import.meta.url),
  "utf8",
);
const gettingStartedSource = readFileSync(
  new URL("../getting-started/page.tsx", import.meta.url),
  "utf8",
);
const compactGettingStartedSource = gettingStartedSource.replace(/\s+/g, " ");
const docsIndexSource = readFileSync(
  new URL("../page.tsx", import.meta.url),
  "utf8",
);
const howItWorksSource = readFileSync(
  new URL("../how-it-works/page.tsx", import.meta.url),
  "utf8",
);
const featuresSource = readFileSync(
  new URL("../features/page.tsx", import.meta.url),
  "utf8",
);
const itemTypesSource = readFileSync(
  new URL("../item-types/page.tsx", import.meta.url),
  "utf8",
);
const proofAssets = [
  "../../../../public/docs/agentic-writing/folder-to-draft.jpg",
  "../../../../public/docs/agentic-writing/folder-to-draft-result.jpg",
  "../../../../public/docs/agentic-writing/rewrite-proposal.jpg",
  "../../../../public/docs/agentic-writing/rewrite-undo.jpg",
] as const;

describe("the agentic writing guide", () => {
  it("keeps the six canonical workflows concrete and recoverable", () => {
    for (const recipe of [
      "Draft from notes",
      "Rewrite a selection",
      "Find related work",
      "Capture a conversation",
      "Publish and collaborate",
      "Update a project changelog",
    ]) {
      expect(recipesSource, `${recipe} recipe missing`).toContain(recipe);
    }

    expect(recipesSource).toContain("PromptCopyButton");
    expect(recipesSource).toContain("Before you start");
    expect(recipesSource).toContain("Success");
    expect(recipesSource).toContain("Undo or recover");
  });

  it("makes recipes discoverable from the documentation navigation", () => {
    expect(navigationSource).toContain('["Writing recipes", "/docs/recipes"]');
  });

  it("falls back to a real selection copy when clipboard access fails", () => {
    expect(copyButtonSource).toContain('document.createElement("textarea")');
    expect(copyButtonSource).toContain('document.execCommand("copy")');
    expect(copyButtonSource).toContain("textarea.select()");
    expect(copyButtonSource).not.toContain("Select and copy");
  });

  it("ships real JPEG proof for the workflows shown in the guide", () => {
    for (const asset of proofAssets) {
      const bytes = readFileSync(new URL(asset, import.meta.url));
      expect(bytes.subarray(0, 3).toString("hex"), asset).toBe("ffd8ff");
      expect(bytes.length, asset).toBeGreaterThan(20_000);
    }
    expect(recipesSource).toContain("folder-to-draft.jpg");
    expect(recipesSource).toContain("folder-to-draft-result.jpg");
    expect(recipesSource).toContain("rewrite-proposal.jpg");
    expect(recipesSource).toContain("rewrite-undo.jpg");
  });

  it("separates the signed-in local CLI from hosted MCP and explains connection options", () => {
    expect(compactAiSource).toContain("installed TextText CLI and your signed-in session");
    expect(compactAiSource).toContain("Local CLI work needs no workspace token or loopback server");
    expect(compactAiSource).toContain("supports bearer-authenticated MCP");
    expect(connectPanelSource).toContain("codex mcp login texttext");
    expect(connectPanelSource).toContain("claude mcp login texttext");
    expect(connectPageSource).toContain("ProjectMemoryInstruction");
  });

  it("keeps edition-specific setup out of unsupported builds", () => {
    expect(connectPanelSource).toContain("nativeEmbeddedAssistantAvailable");
    expect(connectPanelSource).toContain('"unknown"');
    expect(connectPanelSource).toContain('"standalone"');
    expect(connectPanelSource).toContain('"remote-only"');
    expect(connectPanelSource).toContain('edition === "standalone"');
    expect(connectPanelSource).toContain(
      'if (!nativeAssistantAvailable()) return "remote-only"',
    );
    expect(connectPanelSource).not.toContain("Set up the in-app assistant");
    expect(settingsSource).toContain('edition === "native-available"');
    expect(settingsSource).toContain("Connect an external agent");
    expect(connectPageSource).not.toContain("CLAUDE_PLUGIN_INSTALL_COMMAND");
    expect(connectPageSource).not.toContain("CODEX_PLUGIN_INSTALL_COMMAND");
  });

  it("does not offer a loopback preset through the hosted connection form", () => {
    expect(mcpConnectionsSource).not.toContain('name: "Paper"');
    expect(mcpConnectionsSource).not.toContain("127.0.0.1:29979");
    expect(mcpConnectionsSource).toContain('name: "Linear"');
    expect(mcpConnectionsSource).toContain('type="password"');
  });

  it("scopes proposal controls and guarded audience tools to real paths", () => {
    expect(compactGettingStartedSource).toContain("selection Rewrite action");
    expect(compactGettingStartedSource).toContain(
      "previews the exact replacement",
    );
    expect(compactGettingStartedSource).toContain(
      "keeps Undo beside the result",
    );
    expect(featuresSource).toContain("Items stay private by default");
    expect(featuresSource).toContain("Notes and bookmarks are never listed publicly");
    expect(recipesSource).toContain("ask for confirmation before publishing it");
    expect(recipesSource).not.toContain(
      '"Use the in-app assistant or hosted MCP, open a finished article',
    );
  });

  it("qualifies local plugin and CLI paths by edition", () => {
    expect(docsIndexSource).toContain("In the standalone Mac edition");
    expect(gettingStartedSource).toContain(
      "In the standalone Mac edition, a connected Claude or Codex agent",
    );
    expect(howItWorksSource).toContain(
      "In the standalone Mac edition, the local",
    );
    expect(featuresSource).toContain(
      "In the standalone Mac edition, local Claude and Codex plugins",
    );
    expect(featuresSource).toContain(
      "In the standalone Mac edition, Claude and Codex can also use the installed TextText plugin and CLI",
    );
    expect(recipesSource).toContain("In the standalone Mac edition");
    expect(aiSource).toContain(
      "In the standalone Mac edition, local Claude and Codex integrations",
    );
    expect(aiSource).toContain("Local CLI work needs no workspace token or loopback server");
  });

  it("makes the first-value path capture, retrieval, proof, and recovery", () => {
    for (const phrase of [
      "Capture without filing",
      "Find the saved note",
      "Make one visible change",
      "Save from an AI conversation",
      "receipt with the saved title, destination, Open, and Undo",
      "search and document command surface",
      "reports the durable document path",
    ]) {
      expect(compactGettingStartedSource, `${phrase} is missing`).toContain(
        phrase,
      );
    }

    expect(compactGettingStartedSource).toContain(
      "does not need a folder inventory",
    );
    expect(compactGettingStartedSource).toContain(
      "words can be separated or reordered",
    );
    expect(compactGettingStartedSource).toContain(
      "do not need to remember the exact sentence",
    );
    expect(docsIndexSource).toContain('href: "/docs/getting-started"');
    expect(docsIndexSource).toContain('href: "/docs/recipes"');
  });

  it("explains applying existing looks without changing content or identity", () => {
    const compact = itemTypesSource.replace(/\s+/g, " ");
    expect(compact).toContain("without moving the document or replacing its identity");
    expect(compact).toContain("The document keeps its content, assets, and links");
    expect(compact).toContain("A document keeps the version it was given");
    expect(compact).toContain("The document remains editable in TextText");
  });
});
