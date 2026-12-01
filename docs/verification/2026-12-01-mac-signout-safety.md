# Mac sign-out safety

Source-only follow-up to `5116fbe4`. No installed application, browser or actual authorization was launched.

## Corrected behavior

Sign-out no longer acknowledges success immediately at the native bridge. Its callback waits for the existing document save barrier and checked session-file removal. Failure returns to the existing account-menu inline error; it does not open a new alert or login session. The native menu and an already-open status window also expose the failure. A failed deletion rechecks the window’s credential fence, while successful logout retains the normal account-gate transition and preserves document files.

The expected principal is captured before saving. StateStore compares its token/origin under the credential lock before deletion, including the expected signed-out state. A delayed logout cannot delete a newer sign-in. Cache and CLI handoff cleanup precede principal removal; all targets are inspected first, and success requires their absence. Filesystem errors remain failures rather than successful logout.

Cleanup accepts only regular files and symlinks. It never recursively removes a directory occupying a credential/cache/handoff path; symlink targets are preserved. This also corrects the CLI mirror’s error cleanup, which previously used unconditional removeItem after a write failure. Existing account placement, old profiles, recovery formats and server-side revocation policy are unchanged.

## Verification

- 60 focused Developer ID Swift tests passed, zero failures, including five new tests using real isolated filesystem targets. They prove preservation of directories at each session-file path, safe handoff refresh, stale-account/nil-session fences, successful/idempotent logout, untouched local documents and symlink targets, and native failure reporting without a sign-in start. Log: `/private/tmp/texttext-signout-tests.log`.
- 27 focused Store Swift tests passed in the isolated Store scratch build, including the deletion fixtures and fake Apple cancellation regression. Log: `/private/tmp/texttext-store-signout-tests.log`.
- The initial new test fixture compared URL values whose directory hint changed after creating a directory, then tried to read that fixture directory as a file. Corrected the fixture comparison to standardized paths; the final full focused runs above passed. No production workaround was added for that test error.
- Owner package pin remains `eea669ec76b68673014c10c95b90e721c14d67c99de5756f5c8071c968306edb`. `git diff --check` passed. All owned checks terminated.

Installed 1358 remains closed and lacks these changes. Actual save-barrier/logout UI, account switching and persistent-storage failure behavior require installed acceptance later. The broader account-session ownership extraction and renderer-independent durability are still open.
