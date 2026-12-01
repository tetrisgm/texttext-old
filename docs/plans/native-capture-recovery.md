# Native recovery of unfinished captures

Status: required implementation, not delivered. CaptureDialog keeps raw text/title in React state. Native capture delivery currently clears the pending clipboard request once the form accepts it, which proves neither item creation nor recoverable storage. Ordinary editor drafts and native shared checkpoints already have separate recovery formats; preserve those.

## Native authority and record

Add a bounded device-private capture journal through `NativeCaptureRecoveryStore`. It is recovery metadata, not another content primitive or upload outbox. Native code supplies canonical root identity, captured principal/opaque legacy lifetime, window/attachment and page authority. Renderer parameters may supply raw fields and validated destination/template references, never credentials or authority. Keep records outside the workspace's ordinary content tree and search/sync.

The narrow bridge contract is begin, ordered checkpoint, read and compare-and-swap discard. Begin returns a native capture ID. Checkpoint atomically publishes, synchronizes and verifies an exact snapshot before acknowledging its sequence and hash. Preserve raw Unicode, whitespace, title and mode. Reject stale sequences, conflicting equal-sequence bytes, replaced roots, old pages and foreign account/window scopes. Match existing capture input bounds without truncating input or silently reducing ordinary Save capacity.

Acknowledgment is explicitly **recovery-only**. It cannot satisfy native document-close durability checks, authorize Quit/sign-out or display document Saved. Discard requires the current sequence/hash and explicit cancellation, or a verified ordinary create receipt. Keep original bytes on error.

## Form and save integration

Add a small TypeScript capture recovery owner with one checkpoint in flight and the newest pending snapshot retained. CaptureDialog reports exact text/title changes, initial clipboard content and paste changes; VaultApp provides destination/template context. Native renderer recovery restores an acknowledged snapshot into the ordinary capture form. Restoration never files a document automatically.

Current plain `create` generates a fresh UUID per request; do not assume a lost reply is idempotent. Associate the native capture ID with the existing creation-journal/retry-key mechanism for both normal capture and template-based creation. A successful file write with a lost reply must recover its stable item identity instead of creating a duplicate. Preserve template assets and source ownership. A missing/moved destination or changed design requires explicit resolution, without losing raw text.

Retain the record until explicit discard or a verified create receipt associates it with the created item. Provide same-account/root recovery after a renderer restart and an explicit recovery path for records left after a window/app closes. Do not silently rebind old captures to the current root/account, automatically file them, or revive the retired legacy drain graph.

## Decisive verification

- Restore exact native-acknowledged Unicode text/title/destination after isolated renderer death, with zero new documents.
- Hold delivery while newer input arrives; recover only the highest acknowledged snapshot and identify unconfirmed input honestly.
- Exercise reordered/duplicate checkpoints, disk errors, stale discard, account/root/page changes and sibling-window isolation.
- Prove recovery-only receipts cannot pass document durability or Saved status.
- Simulate successful creation with lost acknowledgment and prove one stable item, including template-based capture.
- Preserve original journals; stop all fixture tasks and use isolated inputs.

Bytes never delivered to browser storage or native code, including an unfinished IME composition, cannot be reconstructed. The feature must reduce that exposure without promising that every visible keystroke was durable. Actual installed controls and crash behavior remain separate Mac acceptance.
