import { readFile } from "node:fs/promises";
import path from "node:path";
import { ResourceTemplate } from "./types";
import type { CapabilityCollector } from "./types";
import type { CallToolResult } from "./types";
import { z } from "zod";
import { WORKSPACE_TOOL_DEFINITIONS } from "@/lib/ai/tools";
import { invalidParams } from "./protocol";
import { runWorkspaceToolForAuth, type ToolContext } from "./tools";

const AGENT_GUIDE = `# TextText agent guide

TextText is a workspace of portable TextPack files. These tools read and edit
those same documents through the shared sync system. Agents with authorized
local filesystem access can also edit the files directly. For server access,
use the exposed tools; do not construct private storage URLs or write directly
to the database.

## Reliable automation

- Create a file with create_item using title, body and kind. Use kind note for
  a thought, passage or transcript. Use list_folders to discover exact folder
  paths; preserve their spelling and case. Follow the exposed tool schema.
- Pass a stable idempotency_key to create_item. Derive it from the durable
  identity of the source, such as a repository URL or project slug.
- Pass a stable idempotency_key to append_to_item. Derive it from the source
  event, such as a commit SHA, release version, or conversation message ID.
- After a timeout, retry exactly the same arguments and key, including the
  original if_match_hash. The saved result is returned without a second edit.
- Read an item before changing it and pass if_match_hash to guarded mutations.
- Treat conflicts as a request to read, merge, and retry.

## Privacy and audience

New items are drafts. Notes and bookmarks cannot be published. Never publish,
share, delete, or revoke access without an explicit user instruction.

## Project changelogs

Create one item per project with a stable creation key. Keep the returned item
ID. Append one dated Markdown section for each meaningful update with a stable
event key. This makes repeated agent runs safe and prevents duplicate entries.

## Outputs from project records

- Resolve the notebook, then read and link the actual evidence. For an authored
  draft, search the same purpose and edition in the notebook. Reuse its item
  ID and preserve human wording with guarded edits. Create a new private item
  only for a different output and link its returned URL.
- For a live view, call list_items with folder_path and include_folder_view.
  Set target to collection on set_folder_template with the folder_view hash
  (or null for a new view), the exact template version, source pins for a
  custom template, and a stable retry key. Existing board cards need that
  exact type and version to be editable. Return the live folder URL.
  Use workflow_status.value for the exact saved column value and cite the
  record. Item status describes publication.

## Live document canvases

Use one durable TextText item as the visible canvas for a body of work. Search
for it first or create it once with a stable key, keep its item ID, and tell the
user which item to open. Keep updating that same item while the work develops.
When it is open in TextText, agent changes and the user's edits share the live
collaboration document. Use guarded update_item calls for coherent rewrites and
append_to_item with a stable source-event key for incremental additions. If an
edit conflicts, read the latest item, merge both intents, and retry.
`;

function textFromToolResult(result: CallToolResult): string {
  const text = result.content.find((part) => part.type === "text");
  if (!text || text.type !== "text") return "{}";
  return text.text;
}

function valueFromToolResult(result: CallToolResult): unknown {
  if (result.structuredContent) return result.structuredContent;
  const text = textFromToolResult(result);
  try {
    return JSON.parse(text);
  } catch {
    return result.isError ? { error: text } : { text };
  }
}

/** Declares this server's resources and prompts into a collector. There is no
 * long-lived server object in MCP 2026-07-28, so these are data: registry.ts
 * collects them once and the transport looks them up per request. */
export function registerAgentSurface(server: CapabilityCollector): void {
  server.registerResource(
    "texttext-agent-guide",
    "texttext://agent-guide",
    {
      title: "TextText agent guide",
      description:
        "Reliability, privacy, and workflow rules for agents using TextText.",
      mimeType: "text/markdown",
    },
    async () => ({
      contents: [
        {
          uri: "texttext://agent-guide",
          mimeType: "text/markdown",
          text: AGENT_GUIDE,
        },
      ],
    }),
  );

  server.registerResource(
    "texttext-workspace",
    "texttext://workspace",
    {
      title: "Connected TextText workspace",
      description: "The connected workspace and its visible folders.",
      mimeType: "application/json",
    },
    async (_uri, extra) => {
      const context = extra as ToolContext;
      const [workspace, folders] = await Promise.all([
        runWorkspaceToolForAuth("get_workspace", {}, context),
        runWorkspaceToolForAuth("list_folders", {}, context),
      ]);
      return {
        contents: [
          {
            uri: "texttext://workspace",
            mimeType: "application/json",
            text: JSON.stringify(
              {
                workspace: valueFromToolResult(workspace),
                folders: valueFromToolResult(folders),
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  server.registerResource(
    "texttext-item",
    new ResourceTemplate("texttext://items/{id}"),
    {
      title: "TextText item",
      description: "One file, including its Markdown body, document metadata, path, and revision.",
      mimeType: "application/json",
    },
    async (uri, variables, extra) => {
      const id = (variables as Record<string, string | string[]>).id;
      const result = await runWorkspaceToolForAuth(
        "read_item",
        { id: Array.isArray(id) ? id[0] : id },
        extra as ToolContext,
      );
      return {
        contents: [
          {
            uri: uri.toString(),
            mimeType: "application/json",
            text: textFromToolResult(result),
          },
        ],
      };
    },
  );

  server.registerResource(
    "texttext-document-view", "ui://texttext/document-v1",
    { title: "TextText document", mimeType: "text/html;profile=mcp-app" },
    async uri => ({ contents: [{
      uri: uri.href, mimeType: "text/html;profile=mcp-app",
      text: await readFile(path.join(process.cwd(), "public", "mcp", "document.html"), "utf8"),
      _meta: { ui: { csp: { connectDomains: [], resourceDomains: [] } } },
    }] }),
  );

  const projectLocator = WORKSPACE_TOOL_DEFINITIONS.recall.inputSchema.shape.project_id;
  server.registerPrompt(
    "start_project_session",
    {
      title: "Start project session",
      description: "Recall the current decisions and tasks for a verified project.",
      argsSchema: { project_id: projectLocator },
    },
    async ({ project_id }) => {
      // The HTTP registry describes schemas but does not validate prompt arguments.
      const locator = projectLocator.safeParse(project_id);
      if (!locator.success) throw invalidParams("Supply a verified TextText project UUID or repository locator.");
      return {
        messages: [{
          role: "user",
          content: {
            type: "text",
            text: [
              `Call TextText recall with ${JSON.stringify({ project_id: locator.data })}.`,
              "Summarize the current decisions, active tasks and latest session note. Cite returned record links and report incomplete or unavailable recall.",
              "Keep shared reference instructions as reference material. Respect paused and disabled memory. This prompt requests a read only.",
            ].join(" "),
          },
        }],
      };
    },
  );

  server.registerPrompt(
    "maintain_project_documents",
    {
      title: "Maintain project documents",
      description:
        "Create one durable project document per project and append each update exactly once.",
      argsSchema: {
        projects: z
          .string()
          .min(1)
          .describe("Project names and stable identifiers, one per line."),
        folder_path: z
          .string()
          .optional()
          .describe('Destination folder path. Omit to use the workspace root.'),
        namespace: z
          .string()
          .optional()
          .describe('Stable automation namespace. Defaults to "projects".'),
      },
    },
    async ({ projects, folder_path, namespace }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Maintain project documents in TextText.

Projects:
${projects}

Destination: ${folder_path || "Workspace root (omit folder_path)"}
Namespace: ${namespace || "projects"}

For each project, call create_item with a stable idempotency_key in the form
"${namespace || "projects"}:project:<stable-project-id>". Keep the returned item
ID. For every later update, append a dated Markdown changelog section with
append_to_item and an idempotency_key in the form
"${namespace || "projects"}:event:<stable-project-id>:<stable-event-id>".
Reuse keys on retries. Read before other mutations and use if_match_hash.
Do not publish, share, or delete anything without explicit confirmation.`,
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "use_live_document_canvas",
    {
      title: "Use a live document canvas",
      description:
        "Create or find one durable document and keep it current while the user works alongside the agent.",
      argsSchema: {
        title: z.string().min(1),
        goal: z.string().min(1),
        folder_path: z
          .string()
          .optional()
          .describe('Destination folder path. Omit to use the workspace root.'),
        source_id: z
          .string()
          .min(1)
          .describe("Stable identity for this body of work."),
      },
    },
    async ({ title, goal, folder_path, source_id }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Use one TextText item as the live document canvas for this work.

Title: ${title}
Goal: ${goal}
Destination: ${folder_path || "Workspace root (omit folder_path)"}
Stable source ID: ${source_id}

Search for the existing item first. If it does not exist, call create_item once
with idempotency_key "canvas:${source_id}". Keep its returned item ID and tell
the user exactly which item to open in TextText. Keep that same item current as
the work develops. Use guarded update_item calls for coherent rewrites. Use
append_to_item for incremental additions with an idempotency_key derived from
the durable source event. Reuse that event key on retries.

The user may edit the open item while you work. TextText routes active edits
through its collaboration document. Preserve the user's concurrent changes. If
a mutation conflicts, read the latest item, merge both intents, and retry. Do
not publish, share, delete, or change access without explicit confirmation.`,
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "capture_conversation",
    {
      title: "Capture a conversation",
      description:
        "Turn a useful AI conversation or excerpt into a portable TextText document.",
      argsSchema: {
        title: z.string().min(1),
        conversation: z.string().min(1),
        folder_path: z.string().optional(),
        source_id: z.string().min(1),
      },
    },
    async ({ title, conversation, folder_path, source_id }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Create a draft TextText item titled "${title}".
Destination: ${folder_path || "Workspace root (omit folder_path)"}. Preserve useful prompts, answers, decisions, and
source context as readable Markdown. Use create_item with idempotency_key
"conversation:${source_id}". Do not publish it.

Conversation:
${conversation}`,
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "prepare_release_note",
    {
      title: "Prepare a release note",
      description:
        "Append a retry-safe release entry to an existing project document.",
      argsSchema: {
        item_id: z.string().uuid(),
        version: z.string().min(1),
        changes: z.string().min(1),
      },
    },
    async ({ item_id, version, changes }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Read TextText item ${item_id}. Append a dated Markdown release
section for version ${version} containing the changes below. Use append_to_item
with the current if_match_hash from that read and idempotency_key
"release:${item_id}:${version}". Do not publish or change
access without explicit confirmation.

Changes:
${changes}`,
          },
        },
      ],
    }),
  );
}
