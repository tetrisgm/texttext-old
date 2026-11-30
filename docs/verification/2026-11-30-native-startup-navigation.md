# Mac startup navigation after demo cleanup

On November 30 Pacific time, restarting the regular Mac profile cleared the stale demo view. `My workspace` showed zero folders and one root TextPack, `TextText Changelog-f73442e3.textpack`. The five local folders remain in `~/Library/Application Support/TextText/Recovery/demo-cleanup-20261130T032752`. The live Oracle inventory had the same one root document.

The shared editor’s native startup converted an ordinary lease refusal into a generic error. The editor had no client or accepted edit, but its navigation guard returned false and the close barrier had no idle receipt. Commit `15e7223e` bounds retries for the explicit pre-open busy result and permits Back or Quit after that verified refusal. An unknown startup outcome or retained editing work still follows the existing save and recovery rules.

Signed private Mac build `0.211 (1341)` passed with a separate process holding the real document lease in a disposable connected workspace. The note displayed **Shared editing is busy** and **Reopen file**. Back returned to the test folder. Reopening while the lease was held reached the same status, and **Quit TextText** ended the fixture process normally before the lease was released. Independent readback from Oracle `texttext-oracle-20261130T071344Z-e98df02e` confirmed the exact original revision and content. The temporary authorization was revoked and the fixture moved to recoverable Trash.

The regular owner app reopened on 1341. The changelog opened from Workspace home and **Back to Workspace** returned to the same single document with no folder rows. The installed bundle and all three extensions passed signature and architecture verification. Installer health retained its advisory attestation and workflow warnings.

Focused checks passed 27 TypeScript tests, TypeScript compilation, and the native relay, save barrier, and shared editing suites. Browser fixtures verified Back and the native idle receipt after bounded lease retries, successful reopen after contention clears, and the retained recovery path for an unknown open failure.
