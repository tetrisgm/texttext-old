# Canonical document export

Source after `1d175360`; installed private 1358 and staged private 1359 do not include this change.

The canonical window now exposes a contextual native document-copy control. Dragging offers an AppKit file promise; clicking, keyboard activation and accessibility press use a save panel. Both paths flush the selected document and require its real durability receipt before reading an identity-checked, coordinated snapshot. The exported TextPack preserves exact archive bytes, including assets and unknown entries. Export does not stop an agent, reuse the Quit barrier, rewrite the source or create a second identity inside the workspace.

Account, root, selected item, page epoch, shutdown and renderer availability fence preparation. An eight-second preparation deadline rejects late completion. Once preparation is accepted and background publication starts, the copy is authorized to finish; later account changes do not retract a published file. Publication uses a pinned destination directory, private temporary file, counted writes, fsync and exclusive atomic rename. It refuses existing destinations and cleans its own temporary file on failure. A directory replacement cannot redirect pathname-based writes into the workspace.

## Source verification

- The initial integrated Store-edition run passed 24 focused Swift tests with zero failures or skips, including actual offscreen WKWebView bridge selection/flush, credential mutation, shutdown, timeout, exact archive bytes, stale identity/hash, source protection and existing destination refusal. Log: `/private/tmp/texttext-native-export-integrated-tests.log`.
- All 15 TypeScript bridge tests passed. The first broader type/bundle check exposed a duplicate local variable in the new selection code; it was corrected. Old generated Next validators also referenced retired routes. A fresh source-only TypeScript configuration passed, and the canonical UI bundled successfully at `/private/tmp/texttext-parallel-export-ui`. Existing generated validators were not deleted or treated as current route evidence.
- Adversarial review identified the destination-directory pathname race. The implementation now uses directory-relative `openat`, `renameatx_np` and `unlinkat`; a deterministic replacement/symlink regression covers refusal and cleanup. Seven export/snapshot tests then passed. The final Store-edition integration passed 34 tests with zero failures/skips, including window-session ownership, native ingress fences and sign-in state. Log: `/private/tmp/texttext-parallel-mac-integration.log`. Intermediate integration compiles exposed actor-isolation errors while the window owner was being adapted; those were corrected before this passing run.

## Remaining acceptance

Actual Finder and another editor drops, visible keyboard/save-panel behavior, light/dark rendering and Store sandbox destination grants remain unverified. Offscreen Store-edition XCTest is not sandbox acceptance. No normal app launch, desktop input, real sign-in or public release occurred.

The implementation follows Apple's [file-promise delegate contract](https://developer.apple.com/documentation/appkit/nsfilepromiseproviderdelegate) and [drag-session API](https://developer.apple.com/documentation/appkit/nsview/begindraggingsession(with:event:source:)). Destination callback coordination remains AppKit's responsibility; the source snapshot is coordinated separately.

Final Developer ID edition integration passed **29 focused Swift tests**, zero failures/skips (`/private/tmp/texttext-parallel-mac-developer-final.log`). The final source change avoids sharing a mutable inbox reader across executor boundaries; the rebuilt app delegate has no new actor/Sendable warnings. Fresh source TypeScript checks and the canonical UI bundle passed. The exact owner package pin was restored after all Swift jobs stopped and is excluded from these changes. All owned jobs terminated.
