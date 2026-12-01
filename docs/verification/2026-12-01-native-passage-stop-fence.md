# Native passage Stop fence

A native Stop can fence an authorized passage before its first request reaches the server. The server verifies the authenticated actor, item, retry key and stream under the passage lock. The delayed request regression leaves the original request signal live and verifies zero accepted characters and zero write receipts after Stop. A repeated Stop is idempotent. [Server change](https://github.com/tetrisgm/TextText/commit/908a5dc5)

Mac window close, Quit and account or workspace changes wait for Stop using the issued passage's captured account and stream. When the server cannot confirm Stop, the app requires an acknowledged local save before offering Retry Stop, Continue Locally or Cancel. Continue Locally leaves remote Stop unconfirmed. [Mac change](https://github.com/tetrisgm/TextText/commit/44638ec9)

Source verification passed TypeScript type checking, 78 targeted TypeScript tests and 72 focused Swift tests. The Swift count includes 24 agent, 43 collaboration and five save-barrier tests. Independent static review approved the fence and the local-exit path. Hosted and signed installed acceptance remain open.
