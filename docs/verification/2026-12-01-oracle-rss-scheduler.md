# Oracle RSS scheduler

The uncached build marker reported `texttext-oracle-20261201T132521Z-ffd1e011`. In a disposable private folder in the existing test workspace, the normal owner OPML endpoint imported the NASA news-release feed. The independent initial read found one subscription TextPack and zero saved articles. [Web release](2026-12-01-cleanup-web-release.md)

The scheduled run produced ten ordinary TextPacks beside the subscription by the sixth ten-second read probe. A separate owner credential verified all ten canonical downloads against their inventory hashes, unique UUIDv8 identities, titles and publisher links. Each file named the same subscription ID and feed URL. No manual tick, restart or configuration change was made.

The normal Keep action changed the original TextPack revision and recorded a keep timestamp while preserving its path and ID. Dismiss moved that same item to recoverable Trash. Cleanup removed the subscription first, then sent the other nine articles and the now-empty, identity-guarded folder to recoverable Trash. Independent reads verified the active folder was gone and its files were in Trash.

The harness made 57 HTTP calls. Two additional post-revocation checks both returned 401, and one preliminary build-marker request preceded the harness. Both temporary credentials were revoked and their local scratch file was removed.
