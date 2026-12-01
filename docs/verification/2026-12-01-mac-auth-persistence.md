# Mac sign-in persistence and cancellation

Source-only follow-up to `f081a044`. No real browser, Apple authorization or installed application was launched.

## Confirmed source defects and correction

Browser sign-in previously finished its attempt, called the void StateStore credential writer and reported Linked even if the primary atomic file write failed. That writer also mirrored the attempted replacement credential to the CLI after a failed primary write. A storage error could therefore advertise a session that the app had not saved and split the app/CLI account handoff. This is a confirmed code path, not a proved cause of the owner’s real floating consent box.

StateStore now returns a checked result: the authoritative atomic write, private permissions and exact readback must succeed before a CLI handoff. Browser and native Apple sign-in report a visible persistence failure instead of Linked when that result is false. Existing attempt/generation fences still prevent canceled results from publishing. The browser token-claim operation is injectable for fake/offscreen lifecycle tests; production still claims the one-time code through the existing endpoint.

Both new-sign-in paths now ask for the verified account principal instead of warming the retired `/api/sync/v1/workspace` cache. Existing cached data and legacy credential upgrade paths remain intact. If principal lookup is temporarily unavailable, the existing verification/review path still handles the saved unbound credential; no guessed identity is assigned.

The Store controller also held a canceled authorization flow alive by merely clearing its reference. It now calls the SDK’s `ASAuthorizationController.cancel()` before releasing the controller/anchor. The local SDK header explicitly documents cancellation and its delegate callback; generation/controller identity guards reject that late callback.

## Checks

- 55 focused Developer ID Swift tests passed, zero failures: auth callbacks, gate startup, StateStore placement, legacy identity upgrade and menu/runtime state. The new fake claim tests exercise the actual controller queue/callback path. A real occupied-directory fixture makes the primary atomic write fail; no Linked callback occurs and prior CLI handoff bytes stay unchanged. A successful fake claim proves the account and matching private handoff exist before Linked. Log: `/private/tmp/texttext-auth-persistence-tests.log`.
- Store app target compiled successfully in an isolated scratch directory. Then 36 focused Store tests passed, including an injected authorization controller whose perform/cancel methods never invoke system UI. It verifies duplicate begin coalescing, actual controller cancellation, canceled delegate rejection and idempotent repeated cancel. Log: `/private/tmp/texttext-store-auth-persistence-tests.log`; build log `/private/tmp/texttext-store-auth-persistence.log`.
- Owner package pin unchanged at `eea669ec76b68673014c10c95b90e721c14d67c99de5756f5c8071c968306edb`. `git diff --check` passed; checks terminated.

Private 1358 is still installed and closed. The changes are not installed, not physically accepted and do not prove a previously orphaned system dialog disappeared. Account/session ownership extraction, credential deletion failure handling and renderer-independent durability remain open. Claude implementation tests/public Mac release remain paused; Windows remains deferred.
