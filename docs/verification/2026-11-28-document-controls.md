# Document controls and selected passages

November 28, 2026. The original hosted editor exposed Share and the passage
action in Chromium at 1440 and 390 CSS pixels. Share opened the file access
dialog with the email entry and current grants. The editor showed two
controls named More actions. Its passage action needed a failed click to
explain that the user must select body text first.

The signed-in Chromium regression now checks distinct **File actions** and
**Editor actions**, the **Ask assistant** entry, and visible guidance beside
**Edit selection with assistant**. At 390 pixels in dark mode, the guidance
and action fit within the viewport and Share remains visible. The selection
action opened the assistant with the chosen body passage, submitted a scoped
request, and honored Stop. The provider response in this regression was
scripted. The [selected passage receipt](2026-11-28-live-passage.md) covers
collaboration, caret attribution, and provider acceptance separately.
