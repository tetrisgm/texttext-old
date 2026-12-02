# Private Mac beta acceptance

This fixed phase follows the [owner-requested Fable finish-line review](../reviews/2026-12-01-fable-private-beta-finish-line.md). It freezes a usable private candidate before further blueprint work. The full [blueprint](agent-notebook-blueprint-execution.md) is deferred product backlog, not the active execution goal. The owner confirmed that the ongoing goal should follow this finite finish line; deferred capabilities and material owner decisions are retained, not removed. Public Mac releases, Windows and Claude implementation tests remain paused.

## Candidate rule

Land the tested eight-operation recovery extraction and three-path account-menu preview, then fix the reproduced sibling ownership handoff/close defect. Build one private candidate. Record every line below against that exact installed build; earlier-build evidence is reference only. Stop broad refactoring and new capability work during this pass.

A discovered defect blocks this phase only for silent loss/wrong identity, blocked normal save/navigation/close/Quit/sign-in, or access surviving revocation. Other findings go in Known gaps. A blocking correction requires a successor and a complete rerun. After three candidates still showing a blocker, report the exact failure and seek the owner’s disposition; do not silently remove a desired capability.

## Fixed pass

Candidate 1: **1362**, frozen source `1a237701`, installed signature/architecture verified and installed executable/UI/plist/helper hashes equal the frozen provenance. **2/14 passed; line 2 failed; 11 not yet run.** Candidate 2: **1363**, source `11bf3213`, signed and installed hashes verified. **3/14 passed (1, 11, 12), lines 2 and 5 failed, 9 not run.** Its first rename reached the hosted path with unchanged ID/body; the second move followed by native export retired the editor and failed saving. The alert was dismissed and the test app stopped after preserving all fixture data. The proposed stale-path patch was discarded after its regression also passed shipped code. The actual checkpoint failure remains under independent adversarial review. No line is credited from older builds.

| # | Binary acceptance | Candidate result |
|---|---|---|
| 1 | Root and nested-folder create/edit/save; independent hosted ID/body readback | 1363 pass: actual UI and exact full snapshot text/ID/title in independent hosted readback |
| 2 | Rename and move retain stable ID | 1363 fail: first rename passed, second move then export retired the editor; exact fixture preserved |
| 3 | Trash and restore retain item | Pending |
| 4 | Finder edit reaches hosted item | Pending |
| 5 | Save-panel export equals current source archive bytes | 1363 fail: native export flush refused saving and editor entered recovery |
| 6 | Capture renderer kill and app restart restore acknowledged raw draft; explicit Cancel creates no item | Pending |
| 7 | Ordinary editor renderer failure preserves acknowledged input and never claims unacknowledged input saved | Pending |
| 8 | A owns X; B opening X focuses A, leaves B clean/unchanged/navigable/closable; real dirty B still blocks | Pending on 1363; 1362 evidence retained as reference only |
| 9 | Quit refuses unfinished work, accepts settled work; relaunch succeeds | Pending |
| 10 | Same-account sign-out/sign-in preserves content and presents no repeated consent | Pending |
| 11 | CLI creates/reads stable ordinary item | 1363 pass: existing authenticated helper; exact ID/body readback |
| 12 | Hosted MCP creates/reads stable ordinary item | 1363 pass: three protocol calls plus independent CLI ID/body readback |
| 13 | Existing second account gains explicit access, then revocation denies it | Pending |
| 14 | Trashed/revoked item is absent from Spotlight results | Pending |

With the 673 preserved conflicts present, normal new-item save/navigation/close/Quit must still succeed and the full queue must remain available. Record the conflict-copy manifest (count/bytes/hashes) before and after this pass; do not rewrite acknowledgments or delete recovery bytes.

## Retained gaps and later work

Physical drag export, global hotkeys, Spotlight create/edit/rename coverage, floating-cursor geometry and query-result bundle export stay in the product backlog. Save-panel export is the verified export path. Broader bridge typing, AccountSession consolidation, additional legacy retirement and new features are frozen during this phase unless needed for a blocking defect.

Cold four-action onboarding, fresh release attestations, different-account switching, first-party MCP host and hookless-agent acceptance remain wider blueprint/public-release work. Automatic account-wide memory and shared-memory offerings remain off under existing decisions. Any single-window fallback, Spotlight disabling, hiding drag controls or bulk archiving requires the owner’s agreement.

Candidate 1362 provenance, readbacks and per-line results are retained under `/Users/shokunin/Library/Application Support/TextTextVerification/private-beta/1362`. Recovery UI reached its declared scan limit; originals remain retained with the Finder fallback. Same-name presence avatars also appeared. Both are known gaps, not new refactoring work in this pass.
