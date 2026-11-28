# Vault import from copies · 2026-11-28

The native file picker imports a document as an independent copy with a fresh ID each time. For an offline migration rehearsal with stable identity, run:

```sh
node --import tsx scripts/rehearse-vault-import.ts --manifest /path/to/copy/manifest.json --output /path/to/rehearsal
```

The default previews the result without creating output. Add `--apply` to materialize the same receipt, a `vault` folder and a separate `pending` folder. Choose an output directory beside the source copy. Reapplying verifies exact hashes and paths without writing. Changed, unexpected or incomplete output is reported and left for review. Roll back a rehearsal by setting its output aside and selecting a new directory, or by removing only the disposable rehearsal output after reviewing it.

The version-1 JSON manifest records `blog`, `records`, `pending`, `commentsAndGrantsInventoried: true` and an empty `grants` array. Each record supplies its original `post` and validated snapshot, `path`, `folderPath`, matching `template`, `comments`, and `assets`. Asset entries supply `source`, archive `path`, copied `file`, and `contentType`. Each pending entry supplies the original `itemId` and copied `file`. Source file paths are relative to the manifest. Nonempty comments or grants, unresolved media or templates, duplicate IDs, and path collisions stop preparation. Pending bytes are kept outside the vault for review.

The Mac fixture passed with two document identities, two exact snapshots, one asset and its source reference, and one byte-identical pending journal. Applying and replaying produced one pack per source ID. Reading the retained journal together with its Yjs baseline reproduced the pending text. An unexpected output file prevented replay and remained intact. Removing the disposable output and reapplying produced the same receipt, while the source manifest, asset and journal remained byte-identical.

This verifies offline preparation, readback and discard-and-recreate rollback. Live vault cutover, actual account journals and grants, owner exception review, and release verification remain open.
