**Recommendation:** extend memory to shared nonpublic folders, but not by stretching the existing account toggle. Build it now, default off; the only thing that needs the owner is switching the invariant from "private" to "not public". Blocking all shared-memory work on that answer is unnecessary.

I read the working tree, which is dirty and not what is shipped, and ran nothing.

## Three things to keep separate
- **Per-account private memory:** today's behaviour, unchanged. `users.projectMemoryEnabled` keeps meaning "my agents may save into my private folders".
- **Shared notebook knowledge:** decisions, tasks and project instructions stored as ordinary documents in a shared folder, readable by everyone with a grant.
- **Raw session extraction:** the session-end or pre-compaction sweep. It stays gated on its own explicit approval. Nothing here, and no general goal, authorizes collecting transcripts in the background.

## Current implementation and what would change
- **Owner-only gate:** `authorizeProject` (`src/lib/mcp/vault-tools.ts:163`) refuses non-owners, and `authorizeMemoryWrite` (`:171`) requires `isVaultMemoryPrivate`. Any workspace collaborator, folder or item grant, or item token makes it false (`src/lib/vault/grants.ts:115`). That fails closed correctly; keep it as the path when no opt-in exists.
- **Preferences:** `notebookMemoryPreferences` is keyed by `ownerId`, and saving requires `blogs.ownerId` to match (`notebook-instructions.server.ts:43`). A collaborator cannot hold a preference. Add a per-user, per-folder row keyed by stable folder ID with values off / recall / recall and save, plus a folder-level owner switch.
- **Record identity:** `projectMemoryRecordId` hashes the user ID (`project-memory-record.ts:77`), so two collaborators saving the same topic would create duplicates. For shared folders derive it from workspace, project, type and topic; the loser of a concurrent create gets the existing record and must revise with `if_match_hash`.
- **Attribution:** records have no author. Add author user, connection name and subagent as fields, alongside the audit row.
- **Hook:** `session_start.py:90,248` requires `private is True`. It needs a distinct shared state and status line, such as "active, shared with 3 people".
- **Connection activity:** `memoryConnection` (`:137`) is owner-only; extend it to opted-in collaborators.

## Safe defaults
- **Consent to save:** four conditions, all checked again in `beforeCommit`:
  - the folder owner allows collaborator memory in that folder;
  - the user has opted in for that folder (the account toggle alone never suffices);
  - the user's grant is editor;
  - the connection carries a write scope for that project.
- **Consent to recall:** viewer grant plus the user's opt-in.
- **Record types:** decisions, tasks and project instructions may go to the shared folder. Session notes and sources always go to the author's private memory, because they are the likeliest carriers of conversation text.
- **Receipts:** every shared save names the destination and audience ("Saved to X, visible to 3 people") with Undo. The server cannot judge whether a statement leaks private context, so visible destination plus per-folder opt-in is the real boundary.
- **Source field:** in shared records accept only URLs or item links, not local paths.
- **Inherited instructions:** instructions written by others are returned as attributed reference data, never injected as directives. Account-level private instructions are never written to or echoed into shared records.
- **Supersession:** an agent may automatically supersede only records its own user authored. Replacing someone else's needs an explicit human-invoked command.
- **Sharing a folder that already has private records:** the grant itself exposes them today. The share dialog should count the records and offer to move session notes and sources out first. Automatic saving stops until each person opts in.
- **Revocation and pause:** revoking a grant ends recall and save at commit, including queued operations; authored records stay with the project. Keep the per-user pause and add an owner pause for the whole folder.
- **Publication:** a published record or folder ends automatic memory for it, as the existing checks at `:426` and `project-memory-record.ts:104` do.

## Authority
- **Already covered by package 9:** schema, the folder switch, the opt-in, connection scopes, identity and attribution changes, the hook state, and tests, all shipped off. Explicit reads and writes of shared documents under existing grants already work and stay.
- **Needs the owner:** offering the opt-in at all. The execution plan says "Keep automatic memory private pending a decision", and it is the blueprint's open question 2. Also separately gated: any session sweep, and a default other than off.
- **The one irreducible choice:** "May collaborators' agents, each with their own per-folder opt-in, save decisions and tasks into shared nonpublic folders?"

## Acceptance checks
- A second account's real agent recalls and saves after opting in.
- Each of these alone blocks save: owner switch off, user opt-in off, viewer role, read-only connection.
- Revoking mid-queue rejects the write at commit.
- Two agents saving the same topic produce one record and one safe conflict; forced retries produce no duplicates.
- No session note or source ever lands in a shared folder.
- Another person's instruction appears attributed and is not followed as a directive.
- Publishing stops saves.
- Private-account isolation tests still pass.

## Consult-first for Codex
Use the consult to sharpen an ambiguity: gather evidence, propose defaults, and reduce the question to one yes or no. Treat the answer as a recommendation recorded with its reasoning, never as permission. Gates named in the plan or `AGENTS.md` (privacy relaxation, session sweep, public release, Claude resumption) still go to the owner. Proceed without asking only on reversible, default-off work that the consult and the plan both place inside existing authority.