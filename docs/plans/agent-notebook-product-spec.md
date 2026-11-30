# Agent notebook setup and document experience

Proposed interaction spec for the TextText reboot. The first customer already works in Codex or Claude and has several projects. They want to leave a conversation knowing the useful work will be there tomorrow. They should be able to get value before learning what a skill, connector or TextPack is.

## Where the current experience breaks

Today a notebook links to Connect, the user chooses a CLI, copies setup commands, authorizes the workspace, and can enable project memory. A fresh agent has retrieved and revised private notes. In the reboot board trial Claude created the type and six records, but a person still imported the layout in the browser. A fresh agent found the active task yet often omitted its workflow status. The proposed changes cover discovery, destination, assembly and presentation of results. [Setup receipt](../verification/2026-11-29-notebook-agent-setup.md) · [Board receipt](../verification/2026-11-29-production-reboot-board-handoff.md)

## First connection

| Moment | What appears and what it does |
|---|---|
| Start in the agent | Discover the TextText integration through the host's supported install flow, or follow the setup link once. The description names three recognizable jobs: remember a project decision, make a document from notes, and build an editable page over records. A local CLI path remains available until a directory installation is verified for that host. |
| Start in a notebook | **Connect your agent** keeps the notebook as the return destination. Choose the actual client, such as Codex CLI or Claude Code. Show the shortest verified install action for that client and a copyable fallback. Distinguish Claude chat/Artifacts, Claude Code, Codex CLI and hosted Codex in support information. |
| Choose access | The authorization screen identifies the client, TextText account, workspace, and actual access being granted. Offer a read-only connection for asking questions. Where writes require workspace-wide permission, name that scope. An automatic filing preference does not narrow an authorization grant. |
| Set the memory default | Ask once: **Remember project decisions and ongoing work?** Explain with an example of an agreed decision and a tentative idea. Choices: **Remember across projects** or **Save only when I ask**. Leave automatic capture off until chosen. Store the preference on the account; expose a per-project exception. |
| First useful result | Return to the starting surface. In an existing project, show the resolved notebook and a link to an actual record. For an empty project, let the user save their first real decision. Distinguish authorization, successful private read, and confirmed save. A user can finish setup without creating a dummy note. |
| Next computer or client | Resolve project identity against the connected account. A fresh client may require its own authorization. Show **Reconnect** when a grant expired, keeping the existing notebook mapping. A connection screen must never imply the skill was discovered just because OAuth succeeded. |

## What installing TextText changes in the agent

The setup action is **Use TextText as my project memory**. Offer it inside the host installation and from the notebook’s **Connect your agent** screen. Explain the standing choice in the user's terms: “When you start work, bring back this project's decisions and open work. Remember decisions we settle. Keep documents we make together in this notebook.” Show which account receives writes. The preference follows the account. Each new host shows its own installation, authorization and activation state.

1. **Open the next chat.** On a client with a trusted session-start hook, the plugin checks the preference and resolves the current project before the first answer. For a verified match, load a short brief with effective instructions, active decisions, open work and links to the underlying records. Fetch details on demand. For a previously unseen, identifiable project, start empty and create the notebook on the first meaningful save. A chat without a dependable project signal can use an explicitly selected notebook. Never preload a similarly named project's notes.
2. **Work normally.** The brief gives the agent a standing instruction to consult and maintain this notebook. The bundled skill teaches how to recognize a settled decision, revise an existing task, or create a document from evidence. The signed-in CLI or hosted connector performs the read or write. Starting a session can be deterministic on a supported client. Recognizing a decision in conversation still depends on agent judgment. Acknowledging a save requires a returned record and revision. A failed write stays visibly unsaved.
3. **Ask for an output.** “Write Friday's update” produces a private draft with sources and a link. “Give me a way to triage these” can produce a live editable view over the same records. A host-native Artifact can remain the presentation when the host supports authenticated reads and edits. Tomorrow's agent can still find the underlying work by project. A one-off request can explicitly stay in chat.
4. **See and change the arrangement.** In **Settings → Connected agents**, show the host, workspace, mode, last successful project recall and last confirmed save. Offer **Pause for this project**, **Save only when asked**, and **Disconnect**. Recheck the preference before each automatic write so pausing takes effect in an open chat. Expired access offers reconnect. A slow or unavailable notebook lets the conversation continue with a visible memory status.

Paper's agent picker is a precedent for installing the right integration from inside the product. Its documented flow configures MCP and asks the user to try a design prompt. For TextText, the additional requirement is activating memory on an ordinary project prompt. Codex documents plugin-bundled hooks that require user trust. Claude Code documents a session-start event that can supply context before the first prompt. Verify the distribution path, trust prompt and actual behavior independently on each target client. A tools-only client gets **Connected · available on request**. Reserve **Automatic project memory active** for a verified client after observing successful activation there. [Paper setup](https://paper.design/docs/mcp) · [Codex plugin hooks](https://developers.openai.com/plugins/build/plugins) · [Claude Code hooks](https://code.claude.com/docs/en/hooks)

## How an ordinary conversation becomes memory

With memory enabled, “We decided to keep Cloud optional because the cross-machine test passed” updates a decision and its reason. “Maybe we should do a Cloud demo” stays conversational. An explicit “save this” works in either preference mode. A verified project gets its notebook on the first meaningful save. If the project is ambiguous, use the private inbox and offer **Move to project** rather than guessing. A fork gets its own project identity.

The agent response includes a compact result such as **Updated · Release test · TextText reboot** with the note link. In the notebook, opening that change shows the author, changed passage, time and available source. A replacement decision links to its predecessor. The user can correct the change or undo their agent's edit without discarding a later human edit. Conflict or offline states show whether a change has reached TextText. Retrying the same save should produce one record.

## What the agent can make

These are proposed behaviors for one creation workflow. The user asks for the thing they want. The agent resolves its source records, checks the destination, creates or updates it, and returns an immediately usable result.

| Example request | Result | What happens when someone edits it |
|---|---|---|
| “Draft a blog post about what we learned shipping the reboot.” | A private authored document with its own stable ID, editable prose, and links back to the selected evidence. | Rewording a claim changes the draft. If a source later changes, offer **Review source changes** and preview the affected passage. Preserve human wording until the author accepts. Publishing is a separate explicit action with an audience preview. |
| “Give me a release brief I can send on Friday.” | A dated brief assembled from decisions, tasks and receipts. Keep an existing brief when revising that edition; a new dated edition can stand on its own. | Author edits belong to the brief. Open any source from the passage it supports. Show which statements still lack evidence before sharing. |
| “Make me a way to track the remaining work.” | A live page over existing task IDs, with the requested grouping and allowed edits. Save its design, attach it to the notebook and return a direct page link as one workflow. | Moving a card changes the task. Its status appears in the next agent read, independently of the note's draft/published status. Retrying page creation or changing the layout preserves the task IDs and human ordering. |
| “Build a custom reading room with my references and notes beside them.” | A page that combines authored commentary and live lists of references. Let the agent compose from supported blocks and actions; disclose any interaction the renderer cannot express. | A paragraph edit affects the page. Annotating a source affects that source's record. The edit control and save result name the destination. Save a reusable design separately from its private contents. |

An agent needs a discoverable description of available document types, view components and permitted edits. The first implementation can combine today's record, template and reference operations behind one user-visible result. Add a tool only where an existing operation cannot complete the workflow reliably. Arbitrary document requests do not imply running arbitrary generated code inside TextText.

## Folders, views and incoming sources

The [file-workspace audit](file-workspace-product-audit.md) traces current readers and writers, identifies what to retire and defines the cross-client acceptance checks.

The workspace has one navigation tree. Selecting a folder opens a page showing its contents. Selecting a document in the tree opens that document directly. A folder without an assigned view uses the ordinary document listing, including folders named Bookmarks, Blog, Gallery, Notes and Feeds.

A folder has two independent presentation choices. Its **folder view** arranges the documents together, for example as a blog index, gallery or reading inbox. Its **default document template** gives newly created documents their initial look. A reader template may include its own list beside a reading pane inside the page. Choosing another view removes that pane. Renaming a folder preserves its chosen view, and changing the view preserves document identities, files and links.

An RSS subscription belongs to a destination folder. Each incoming entry creates one ordinary TextPack there with its source URL, feed identity and entry identity. Repeated polls reuse that identity. A folder can receive several feeds and also contain handwritten notes and manually saved links. A reading inbox can expose unread, keep and dismiss actions on feed entries. Keep retains the existing document and annotations. Dismiss removes the entry from the inbox and records the decision so another poll cannot resurrect it. Deleting a file is a separate explicit action. Feed refresh must preserve human edits and reading decisions.

For acceptance, create an ordinary folder called Bookmarks and put a plain note in it. Opening the folder should show one workspace tree and a regular listing. Opening the note should show a note. Explicitly choose the reading inbox and verify its page-local list appears. Attach a disposable feed, poll twice and verify one file per entry. Keep one, annotate it, dismiss another, and change the folder to a gallery. Verify stable file IDs, annotations, dismissal across refresh and the ability to open those same records through Finder and an agent.

## Tools inside a document

Documents and folders have stable identities. People choose a template to change how one looks, and agents can apply the same template. Questions, requests to pull out a decision, and reviews belong in the ordinary conversation. TextText gives the agent the current selection, access to the relevant records, stable references and revision history so it can carry out those requests.

**Save linked page** is a candidate for a contextual tool. Pasting a URL leaves it as a link. When a person selects it and asks to keep the page, TextText should create or reuse a private source document, preserve the original URL and surrounding prose, and link the source from that passage. An authorized agent should be able to invoke the same operation. The result should say whether readable content was captured or only the URL was saved.

To verify this workflow, save a linked page, add an annotation, then have a fresh agent cite the saved passage and the annotation. Repeating the capture should retain the same source ID and the person's annotation.

## How TextText fits an Artifact or another client

**Render a TextText page.** Return its stable link plus a preview where the host supports one. Opening the full page retains its layout, current data and access checks. Verify embedding per host. A working link is the fallback.

**Use TextText as the data behind the host's own interface.** The host owns its design and interactions. The connection resolves the project, returns authorized records with stable IDs and revisions, accepts a scoped edit, and returns the saved revision or a conflict. A disconnected control shows an unsaved change and can retry safely. Opening a shared Artifact must respect the actual viewer's access. Test with a second account before promising shared editing.

Proposed presentation convention: a live view says **Live from TextText** and opens its source notebook; a derived draft offers **Sources**; a standalone artifact can stay standalone. A connected user can explicitly keep a one-off result in TextText. Exporting a design never carries the source project's private records by default. Claude and Artifact trials are deferred until the owner resumes Claude use.

## Teaching is a notebook feature

The existing project board puts **Agent instructions** first. From the notebook menu, show the effective instructions for this project, each rule's source, and whether it comes from the account or this notebook. Start with a read-only view. In the next slice, a correction in chat such as “cite the receipt when you mark a release check passed” offers **Save as notebook instruction**. Show the proposed wording, destination and existing matching rule. Choices are **Use this time**, **Save for this notebook**, or an explicit account default. Revising a rule previews a diff. Disabling an override reveals the inherited rule and Undo restores the previous revision.

A skill teaches the agent when and how to use these capabilities. The connector supplies the actions. Notebook instructions say how this particular project works. A source document, an imported guide and a private note remain ordinary content until deliberately selected as guidance. Only claim that a client read a rule when an observed read or client signal supports that statement.

## Delivery order and release checks

0. **Prove the installation changes an ordinary session.** In a clean Codex profile, use the customer install path and opt in once. Start in the reboot repo with no project-specific prompt, pasted instructions or notebook open. Settle one decision and float one tentative idea. Assert one durable decision, its reason and no saved tentative idea. Move a task in TextText, close the chat, and ask a fresh session “What should I tackle next?” Check the exact task, current status, decision and observed startup read. Repeat in a second project and with capture paused. Verify that a denied hook or expired authorization cannot show active status. Repeat recall on a second installation using the same account and project. Switch accounts in the same checkout and verify the first account’s records stay absent. Include an ordinary note worded as an instruction and check it triggers no action. Record host version, activation and actual reads/writes. The earlier [prepared-client trial](../verification/2026-11-28-hosted-memory-onboarding.md) provides a baseline for recall and capture.
1. **Show what governs the notebook.** Deliver Agent instructions with source, scope, inheritance and current effective rule. Verify a conflicting notebook override and neighboring project in the test account.
2. **Teach one rule and use it tomorrow.** Save a correction during real work, revise it and undo it. A fresh Codex session gets only a new receipt and an ordinary task. Observe rule discovery and verify the saved output. Measure setup success, unaided skill selection and correct execution separately.
3. **Make two different outputs from one notebook.** From an ordinary request with no product name, produce a private blog draft and a populated live page. Open both from the agent reply without manual assembly. Change prose and move a task, then assert exactly which records changed. Reissue both requests and check reuse, human edits and source links. Test a one-off request with memory disabled.
4. **Prove an external rendering path.** On a supported host, demonstrate a rendering of a TextText page and a host-designed interface reading and updating the same records. Exercise a stale edit, revoked access and a second viewer. Publish a per-client support matrix with actual outcomes. Use Codex first; native Claude selection and Artifact writeback need their own later receipts.

Use disposable identities, the TextText reboot notebook, and actual host clients for acceptance. This specification does not change shipped behavior.


## Verified client support

| Client | Verified behavior | Remaining acceptance |
|---|---|---|
| Codex CLI on Mac, with trusted plugin and signed-in helper | Fresh sessions used the notebook rule and its revision, integrated a linked wiki receipt, saved a private article, and attached an editable board over the original task. Independent reads confirmed repeat requests preserved human edits and card status. | Public plugin installation and live GPT-5.4 trials verified the returned article and board links, human edits and repeat requests. Mini missed two ordinary captures and included a tentative idea on a third attempt. [Live outcomes](../verification/2026-11-29-live-codex-notebook-editions.md) · [Fresh-session receipt](../verification/2026-11-29-codex-notebook-workflows.md) |
| Standalone Mac app | Signed build 1317 showed inherited rules, saved and revised an override, restored an earlier revision, and returned to the default. | Verified on this Mac against a disposable service. Hosted browser teaching also passed. [Hosted teaching receipt](../verification/2026-11-29-hosted-notebook-instructions.md) [Installed receipt](../verification/2026-11-29-mac-notebook-instructions.md) |
| Hosted MCP with a link-capable client | Production verified an authenticated board URL and cross-interface updates to the same records. | A Chromium reference host verified guarded edits, stale-write handling, view-only access, revocation, and bidirectional editing between its own checklist and the TextText editor. A separate recipient opened the same private note through the widget and browser link, saved after promotion to editor, and lost access after revocation. [Two-account receipt](../verification/2026-11-29-separate-account-document-app.md) First-party chat-host rendering is unverified. [MCP Apps receipt](../verification/2026-11-29-production-document-mcp-app.md) [Live board receipt](../verification/2026-11-29-live-agent-project-layout.md) |
| Claude Code, Claude chat and Artifacts | Earlier CLI capture and cross-agent recall have receipts. | Claude usage remains paused; the new teaching workflow and native Artifact rendering have no acceptance receipt. [Earlier CLI receipt](../verification/2026-11-28-hosted-memory-onboarding.md) |
