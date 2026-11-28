# Local browser collaboration · November 28

Ran the production Next.js build on loopback with a disposable Postgres database, vault and two synthetic browser logins. The Connect form enabled and disabled project memory, and both settings persisted across reload. The executable editing check is `scripts/verify-file-collaboration.ts`. Its two test account addresses must exist in the disposable database.

Two accounts edited one note concurrently in Chromium. Each saw the other's presence and comments. Undo removed only its author's text, redo restored it, and simultaneous inserts at the same position survived. Two offline tabs owned independent IndexedDB journals. Reloading one tab restored its own unsent edits, preserved the other tab's edits, and all three editors converged after reconnect. The saved TextPack matched the screen. A member opened a note created in a new folder without reloading. Downgrading the member prevented its next write and updated the open editor.

The successful run measured 12 small text edits at 544 ms median and 682 ms maximum input-to-visible-text latency. Earlier concurrent development and production runs reached 1.3–2.2 seconds. These measurements describe the local test workload. No browser runtime errors were observed in the successful run.

The original fixture still inspected localStorage for v1 journals and assumed a literal Untitled filename. The corrected checks read committed IndexedDB records, follow the selected item's actual path, and open the folder navigation before looking for the shared folder. Installed native clients and cross-machine transport require separate acceptance.
