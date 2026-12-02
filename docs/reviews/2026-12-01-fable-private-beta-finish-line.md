# Fable private-beta finish-line review

Requested by the owner December 1, 2026. One read-only Claude Fable 5.2 (`claude-fable-5-2`) consultation at low effort, no tools, one turn; reported cost $0.7134676. Based on the supplied blueprint, execution ledger and current installed evidence, not an independent code or runtime inspection. The owner subsequently requested that execution follow this finite private-beta boundary. The wider blueprint remains deferred backlog. This review does not authorize feature removals, resolve privacy choices, resume paused work or qualify a public release. The response below is preserved as received.

Based only on the text you supplied; nothing was run.

## 1. Why it circles

- **The blueprint became a backlog.** It was a product vision with 11 packages and it asked for three first commits. Nearly all 11 were executed, then a crash review and a legacy retirement were stacked on top, and each added its own "remains open" rows.
- **No build was ever frozen.** Receipts are spread across 1343, 1348, 1350, 1352 to 1356, 1358, 1359, 1360 and 1361. Evidence never accumulates on one candidate, so every new build silently reopens installed acceptance.
- **Receipts decay.** "All 673 acknowledged" was true on 1356 and is false now. Source-level passes are being reported next to open installed checks, which is why "nearly done" keeps being both said and wrong.
- **Retirement reopened working capabilities.** Spotlight, drag-out, hotkeys and multi-window were all re-implemented during qualification. The current blocker comes from the new shared-root window code, not from the product.

Executing every architecture recommendation before a usable beta was a mistake. The features that landed are fine and stay. The error was running refactoring, retirement and new capability work during qualification, with no rule for what a finding must be to block.

## 2. Private-beta finish line (Mac, one build)

Every check below runs on one candidate build N. Receipts from older builds do not count toward it.

**WP1: Sibling window open.**
- Accept: window A owns item X, and opening X from window B focuses A.
- Accept: B stays where it was, with no error, no recovery controls and no unsaved guard, and it navigates and closes without a prompt.
- Accept: a sibling with real unacknowledged edits still blocks.
- Fix direction: "routed to owner" is a successful result, not a recovery error, and the guard keys only on actual unacknowledged state.
- Stop: one fix plus one corrective attempt. If it still fails, fall back to single-window for the beta (**owner agreement required**).

**WP2: Land the typed sync-recovery handler.**
- Accept: the Store check is green and it is committed as is, with the account-menu preview as a separate commit.
- Stop: if the check is red and not fixed in one pass, move it to a remote branch and proceed from `a17f0ce1`. Do not extend typing to other bridge operations.

**WP3: The 673 conflicts stay inert and honest.**
- Accept: a manifest (count, bytes, hashes) is recorded once and is identical after the candidate pass.
- Accept: with all 673 present, a new document saves, shows saved, and does not block close, navigation or Quit.
- Accept: Review saved work lists all 673.
- Stop: no re-acknowledging, migration, deletion or root-cause dig.

**WP4: One installed acceptance pass, fixed script, each line pass or fail.**
1. Create, edit and save at root and in a nested folder, with hosted readback of ID and body.
2. Rename and move keep the ID.
3. Trash and restore.
4. A Finder edit of a TextPack reaches hosted.
5. Save-panel export is byte-identical.
6. Capture recovery rerun: renderer kill, app kill, Recover, Cancel.
7. Renderer kill mid-typing loses only unacknowledged input, and the UI never claims it was saved.
8. WP1 checks.
9. Quit is refused with unfinished work and clean otherwise, and relaunch restores.
10. Sign out and back in to the same account with no loss.
11. CLI create and read.
12. MCP create and read.
13. Share to a second account, then revoke, and access is denied.
14. A trashed or revoked item is no longer returned by Spotlight.

**WP5: Close the ledger.**
- Accept: `docs/HANDOFF.md` holds three lists only: Beta passed on build N, Known gaps, Deferred.
- Accept: the blueprint execution doc is marked as historical vision, not an execution goal, and the 673-acknowledged claim is corrected.

**Stop rule for discoveries.** A finding blocks only if it is one of:
- silent loss or wrong identity;
- a normal close, navigate, save, quit or sign-in that is blocked;
- access that survives revocation.

Everything else goes to Known gaps, unfixed. A blocking finding gets a fix, a rebuild and a full script rerun. If the third candidate still has a blocker, stop and report that exact failure to you.

**Public-release gates, paused and not part of this:**
- Cold onboarding and the four-action setup count.
- Release attestations.
- Switching between two different accounts.
- First-party MCP hosts and hook-less agents.
- Claude and Windows.

## 3. Freeze, defer, amputate

**Freeze (no further changes this release):**
- Bridge typing beyond WP2, the native policy runtime, and AccountSession consolidation, unless a blocker requires it.
- Tool-surface reduction, retirement of `sync/v1` writes and `LiveTextTextSyncAPI`, and SQL-era tables.
- RSS and feeds, designs and query views.

**Defer (kept in the vision, not a beta gate):**
- Physical Finder drag: the save panel is the verified path.
- Spotlight create, edit and rename coverage.
- Global hotkeys, floating-cursor geometry, query-result bundle export.
- Zero-loss handling of unacknowledged input. The gate is that the loss is disclosed, not that it is zero.

**Needs your agreement; none of these is authorized by me:**
1. Single-window fallback if WP1 fails twice.
2. Disabling the Spotlight publisher for the beta if step 14 fails. Stale excerpts after revoke are a privacy matter.
3. Whether drag-out ships visible but unverified, or hidden.
4. Any bulk "archive all 673" action, which must be explicit and owner-triggered, with files retained.
5. Shared memory offering, session sweep and account-wide memory stay off as they are now.

Nothing above deletes data or removes a capability from the product vision.

## 4. Worklist for Codex

1. **Now:** wait for the Store check and execute WP2.
2. **In parallel (read-only or docs):**
   - Take the 673 manifest.
   - Write the WP4 script into `docs/HANDOFF.md` and freeze it before the build.
   - Do the WP5 rewrite.
3. **Serial, after WP2:** the WP1 fix, with a hidden-controller regression test for the "sibling routed to owner, then closes" case.
4. Build one private candidate N, install it and run WP4 once.
5. Triage by the stop rule, with at most two corrective candidates.
6. Report pass and fail by script line.

**Typed extraction: land it.** It is finished, tested, and sits in the file WP1 must edit, so parking it would create a merge problem. It lands as is and goes no further.

**The 673 conflicts are preserved data, not a defect queue.** Fail-closed on stale acknowledgement tokens is correct behaviour. The work is the manifest, the non-blocking proof and the honest list. Whether and when to clear them is a later decision for you.

## 5. Completion contract

- **Done** means build N passed the 14-line script once, and `docs/HANDOFF.md` lists what passed, what is knowingly missing, and what is deferred.
- **Status** is reported only as "X of 14 on build N, failures: ...". "Nearly done", "source verified" and receipts from other builds do not count.
- **New ideas, reviews and refinements** found on the way go to a list. They do not enter this release unless they lose data, block a normal action or leak access.
- **No timers or soaks.** The script runs once per candidate, and there are at most three candidates before the decision comes back to you.
- **The five decisions in section 3 are yours.** Until you answer, the default is the capability stays and its gap is listed.
- **After done:** the next scope is chosen by you from the Deferred list, one item at a time, not by reopening the blueprint.
