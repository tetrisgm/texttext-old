# Mac CLI convenience filing

The signed installed 0.211 (1347) helper and retained signed 0.211 (1343) helper both filed an authenticated `texttext new` with no folder in `Notes`. Each check used a disposable PostgreSQL workspace served by the normal vault and agent routes over loopback. `Notes`, `Bookmarks`, `Blog` and `Work/Nested` were present. The 1343 run exercised the convenience commands alone because that helper predates `checkout`.

The corrected helper omits the inferred folder from an unqualified `new`, leaving root filing and template selection to the canonical command. An explicit folder still resolves to its canonical spelling. An unchanged retry with a matching earlier `Notes` receipt returns that document and creates nothing.

The freshly built helper passed the full checkout/apply fixture and six convenience cases. `new`, text capture and standalone URL capture each saved once at root and once in `Work/Nested`. Independent reads verified canonical paths, stable IDs, titles, Markdown, bookmark URLs and revisions after each keyed retry. A seventh case replayed a simulated older `Notes` receipt with no extra write. All 72 selected Swift tests and the fresh source TypeScript check passed. The fixture removed its temporary database, credentials and server on exit.

Positive verification used the locally built helper. Signed installed verification of the correction is pending the next private build.
