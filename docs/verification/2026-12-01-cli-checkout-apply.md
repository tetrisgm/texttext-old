# CLI Markdown checkout and apply

The Mac-built `texttext` executable checked out two nested private TextPacks into a new detached working directory. The fixture used the production directory, manifest, download and command routes over HTTP and a scratch PostgreSQL database. A read-only Fable 5.2 consultation reviewed the path, scope, asset and recovery design.

- An unchanged apply issued zero write commands. The second account was refused. A missing local file left its canonical item present, and a same-content rename was rejected.
- Applying an edit kept the original item ID, exact embedded image bytes and caption. A new plain Markdown file became a private nested TextPack with the filename title and exact body.
- The fixture dropped one create response and one replacement response after commit. Rerunning apply replayed the exact request. The first confirmed edit survived the partial batch, the new item was created once, and a newer local edit remained available after the replay.
- A dropped Trash staging response produced the same review on retry. The item stayed active until fixture owner approval. The next apply reconciled the exact item and base with recoverable Trash. A denied review cleared its pending request and left the item active. A same-hash move rejected the old checkout path before a replacement could commit.

The current fixture compared checkout metadata against the original TextPack SHA-256 and the exported Markdown SHA-256. After apply, the returned revision and recorded checkout revision matched the SHA-256 of the independently reread canonical TextPack. The revised Markdown and the retained image each matched their own saved hash. The replayed create receipt also matched its canonical TextPack hash.

Checkout exports existing assets as read-only copies. Add assets, create destination folders and move files through the existing TextText commands. The focused run passed 81 server tests, 144 Swift CLI tests with one skip, TypeScript and scoped lint. This receipt covers the locally built CLI and route tests. Repeat with a deployed server and a signed installed helper before claiming customer availability.

Run `scripts/verify-cli-checkout.sh /absolute/path/to/texttext` after building the Mac CLI. The script removes its loopback fixture and stops PostgreSQL on exit.
