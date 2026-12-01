# External reader compatibility retirement

The reboot removes the legacy Feedbin v2 catch-all, Google Reader catch-all, and Google Reader ClientLogin routes. This ends those external reader integrations. A source search found no app, Mac, script or plugin callers of their URL paths. The removal follows the blueprint's explicit legacy API retirement scope and the owner's fresh-product reset.

The routes served the historical SQL reader model. The retained libraries still have internal and test callers, so they were not deleted. Canonical file subscriptions, OPML, public feeds, bookmark import and viewer reading state remain separate implementations.

Next route type generation completed for the local, development and Oracle build directories. None advertises either retired API prefix. TypeScript exited successfully. The retained Reader library tests passed 2/2. The final frozen release must verify absent routes on the live deployment; that check is open.
