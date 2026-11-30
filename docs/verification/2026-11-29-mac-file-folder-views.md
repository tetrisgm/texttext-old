# Installed Mac folder views

Signed installed build 1329 included [44dac402](https://github.com/tetrisgm/TextText/commit/44dac402). The isolated test account and workspace used a loopback server. At **Workspace home**, the sidebar and root listed the actual **Bookmarks**, **Recovered**, **Research**, and **Templates** folders. The root showed its own **Root receipt** and no nested documents. **Bookmarks** and **Research** each opened the same plain List/Cards view with a matching note.

In **Research**, **More → Choose folder design** previewed **Bookmark library**. **Keep folder design** added the reader pane. Opening **Bookmarks** showed the same generic collection as before. Returning to **Research** reopened its saved reader. The mixed note in the reader offered **Open document**. The sidebar disclosure for **Nested** showed the saved **Nested note** title before it was opened, although the filename was generated as **Untitled**. Clicking it opened the expected item. In **Research**, keeping **Plain list** removed the reader pane and left the note in place.

Independent reads found six fixture notes at their original paths and the saved **Plain list** in the marked `Research/Folder view.textpack` with SHA-256 `a290b3e0371d945e421b16f08ea96a0e6a73c89f75e020c92ceac0e9edc5908f`. Five note archives were byte-identical to the seeds. The opened nested note normalized its Markdown frontmatter and added the seed Markdown's final newline to the structured body. Its ID, title, wording, and saved template matched.

The test app exited, loopback HTTP and Postgres stopped, and the normal canonical app reopened **My workspace**. [Earlier hierarchy and saved-title checks](2026-11-29-mac-workspace-hierarchy.md).
