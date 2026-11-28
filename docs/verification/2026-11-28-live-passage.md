# Selected passage editing and Stop

- The owner-only web workspace opens the existing assistant from a body selection. Chromium exercised the real WebVault entry, captured the selected text, observed a scoped `/api/ai` request, and used Stop without starting a second request. Its HTTP responses were scripted.
- The `/api/ai` route test used a scripted model stream. It verified same-origin enforcement, the named assistant's editing presence request, the absence of tool access, and that the stream emits saved text and skips a late delta after cancellation.
- The file engine test used one temporary vault, two independent human Yjs clients, and two acknowledged assistant writes. A fresh read preserved both human changes and the accepted assistant prefix. A buffered fragment and a late fragment never reached the saved note. The durable receipt recorded two AI writes.

A connected model provider, deployed browser session, and two simultaneous human browser sessions remain unverified by this receipt.
