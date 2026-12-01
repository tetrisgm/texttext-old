# One Mac sign-in session owner

Source-only follow-up to `d47fde46`. No real authorization, installed application or browser was launched.

## Change

`AppSignInSession` owns browser/Store Apple provider selection, state presentation, notifications and cancellation. AppDelegate now depends on that single owner rather than constructing and merging both controllers. Checked credential persistence and existing attempt/generation fences stay in the providers; logout still waits for the document save barrier and expected-principal deletion.

This fixes a concrete Store mismatch: the account gate previously watched and canceled only the browser controller, so an active Apple flow left the wrong gate state and cancellation target. The gate and status window now use the same effective state and provider-specific hint. Begin is coalesced across both providers; switching methods requires ending the pending flow. Provider transitions publish one final state instead of intermediate cancel/reset notifications. Gate Close explicitly cancels pending authorization; closing an idle/successful gate does not cancel anything.

The owner never begins authorization from construction, state observation, passive setup links or cancellation. AppDelegate’s provider-specific injection seam was removed in favor of injecting the single owner. No credential layout, workspace identity, recovery format, grant or stored data changed. This is the provider-lifecycle portion of account-session consolidation; broader credential/root/connection ownership is still open.

## Verification

- 59 focused Developer ID tests passed, zero failures. Log: `/private/tmp/texttext-session-owner-tests.log`.
- 59 focused Store tests passed, zero failures, including fake Apple/browser exclusivity. Log: `/private/tmp/texttext-store-session-owner-tests.log`.
- New tests use the actual offscreen AppDelegate gate and owner, with fake system-session start/cancel methods. They verify duplicate begin coalescing, one state notification per transition, late canceled callback rejection, correct gate Cancel, gate Close cancellation, hidden window state, the Apple hint and absence of a parallel browser authorization. Existing persistence, logout, repair and startup tests also ran. None calls applicationDidFinishLaunching or starts real system authorization.
- Owner package pin remains `eea669ec76b68673014c10c95b90e721c14d67c99de5756f5c8071c968306edb`. `git diff --check` passed; both test jobs terminated. Semantic system colors are unchanged; actual installed light/dark rendering remains unverified.

Private 1358 remains closed and does not contain this change. Installed provider selection/Cancel/Close and cold-start acceptance remain open. This source result does not prove an existing orphaned system consent box disappeared.
