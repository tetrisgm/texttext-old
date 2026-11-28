import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WorkspaceStart } from "./WorkspaceStart";

const memory = "Project Memory ad20f16c39bf93031bfb37e4";

describe("workspace home", () => {
  it("presents actual project and inbox records without exposing the storage folder name", () => {
    const html = renderToStaticMarkup(<WorkspaceStart busy={false} connectHref="/connect"
      listing={{ root: "vault:fixture", folders: ["Projects/Personal", memory], items: [
        { path: "Projects/Personal/First.textpack", title: "Workshop notes" },
        { path: `${memory}/One.textpack`, title: "Atlas project memory: Hosting" },
        { path: `${memory}/Two.textpack`, title: "Atlas project memory: Review" },
        { path: `${memory}/Folder view.textpack`, title: "Private layout title" },
        { path: "Project Memory Inbox/One.textpack", title: "Unfiled decision" },
      ] }}
      onNote={() => {}} onCreateNotebook={async () => {}} onOpenFolder={() => {}} onOpen={() => {}} />);
    expect(html).toContain("Your notebook");
    expect(html).toContain("Agent memory");
    expect(html).toContain("<strong>Atlas</strong>");
    expect(html).toContain("Unfiled decision");
    expect(html).toContain('/connect#project-memory-heading');
    expect(html).not.toContain(memory);
    expect(html).not.toContain("Private layout title");
  });

  it("uses a neutral notebook label when project records disagree on a name", () => {
    const html = renderToStaticMarkup(<WorkspaceStart busy={false}
      listing={{ root: "vault:fixture", items: [
        { path: `${memory}/One.textpack`, title: "Atlas project memory: Hosting" },
        { path: `${memory}/Two.textpack`, title: "Orion project memory: Review" },
      ] }}
      onNote={() => {}} onCreateNotebook={async () => {}} onOpenFolder={() => {}} onOpen={() => {}} />);
    expect(html).toContain("<strong>Saved project notebook</strong>");
    expect(html).not.toContain("<strong>Atlas</strong>");
    expect(html).not.toContain("<strong>Orion</strong>");
  });
});
