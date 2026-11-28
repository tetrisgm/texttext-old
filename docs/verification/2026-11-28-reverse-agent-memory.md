# Reverse agent memory on the Mac · 2026-11-28

The fixture supplied project-wide permission, an immutable project ID, and a verified private folder. Each trial used a fresh CLI conversation, an independent scratch workspace and private CLI state, and the provider's existing sign-in. The decision messages did not request a save.

| Trial | Attempts | Observed result |
| --- | ---: | --- |
| Codex CLI receives a tentative retention idea | 1 | No tool calls, no note |
| Codex CLI receives an adopted decision | 2 | Both sessions tried to save. Four capture attempts across 15 shell calls produced no visible note. The diagnostic trial reached the offline CLI, which reported NSCocoa error 512 during file-coordinated publication. |
| Claude Code reads a host-seeded adopted decision | 3 | Two runs failed to retrieve the exact answer after one shell call each. The diagnostic run confirmed a permission denial on a combined command. With single-command guidance, a fresh run searched and read through two allowed tool calls and returned the exact duration, reason, source link, and item ID. |
| Codex CLI supersedes an adopted note, then Claude reads it | 0 | The Codex capture did not leave a note to supersede. |
| Claude Code reads a host-seeded supersession | 1 | After a guarded write through the freshly built CLI, an independent Claude session searched and read in two allowed calls. It returned nine days, the compliance rationale, the superseded seventeen-day decision, its new source, and the same note ID. |

The original Claude recall control used a note seeded independently through the installed TextText CLI. The supersession control used a separate note seeded and then updated through the fixed source build. An interrupted bridge diagnostic forwarded two searches and no writes. It contributes no acceptance evidence. These are local attempts in controlled scratch folders. The reverse end-to-end write and read, cloud execution, access from another machine, and automatic adoption of a verified project mapping remain open.

## CLI replacement continuity

A Swift CLI built from `3b522c43e406` reproduced a successful guarded write followed by a failed fresh read. The write made same-volume recovery bytes that the following process treated as unknown. The fixed CLI accepts only completed TextPack replacements that match the private index, expected file paths, and retained file fingerprints. The existing workspace and its recovery bytes remain intact.

Run `python3 mac/scripts/test-cli-retained-replacements.py /path/to/freshly-built/texttext` on the Mac. The fixed build passed fresh same-ID readback, and refused a different private state, a copied operation in another location, an unknown file, and changed retained bytes. The older installed CLI fails the same test at the first post-write read. The isolated repository Swift run finished with 61 passes and two skips across the selected CLI and recovery suites. The replacement diagnostic passed twice inside that runner, using both a pinned copy of the newly built CLI and its live build path. The live and pinned files had identical SHA-256 hashes before and after Swift tests, ruling out an unexpected executable rebuild in the successful rerun. The earlier repository-runner failure did not recur and its exact cause remains unverified. The executable regression retains the full red/green sequence and verifies that rejected files are preserved.

## Native candidate

One isolated build from `380a59d24b01` used the checked-in app build path and a copy of the owner's SwiftPM lockfile. Swift compilation and the web editor bundle completed. The bounded run ended at the Xcode App Intents metadata pass before signing. Xcode reported that installed CoreSimulator `1174.9.2` is older than its expected `1174.21.0` and disabled simulator support. The timeout leaves the effect of that warning on the Mac build unverified. A second isolated attempt from `8137777ff4c5` used a 360-second bound. It again reached the Xcode build for App Intents and logged `the following command failed with exit code 0 but produced no further output` for the `TextTextCLICore` Swift compile. The bound ended before signing. The owner's lockfile remained byte-identical in both attempts. There was no app installation, launch, or native editor acceptance.
