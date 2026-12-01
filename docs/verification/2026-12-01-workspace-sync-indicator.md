# Workspace save status

The Mac account control combines the active document's save state with the mirror's reported work. It shows **Saved** after an idle successful mirror pass with no active editor save pending, **Saving** while either is pending, and **Sync needs attention** for retained conflicts, offline errors, or expired authorization. Its menu opens recovery for a reported item path and keeps sign-in and workspace recovery available. Paths clear when the account changes. Web displays the active document's status in the workspace header.

Source checks exercised the renderer in isolated Chromium, including an open editor reporting Saving while the mirror was idle, a specific damaged item, and authentication taking priority. The Swift mirror suite passed, including exact conflict bytes and a repeated pass. Focused Swift regressions verify the affected file path and clearing status on account change. Signed installed and hosted checks remain open.
