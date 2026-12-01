# External reader compatibility retirement

The reboot removes the legacy Feedbin v2 catch-all, Google Reader catch-all, and Google Reader ClientLogin routes. This ends those external reader integrations. A source search found no app, Mac, script or plugin callers of their URL paths. The removal follows the blueprint's explicit legacy API retirement scope and the owner's fresh-product reset.

The routes served the historical SQL reader model. The retained libraries still have internal and test callers, so they were not deleted. Canonical file subscriptions, OPML, public feeds, bookmark import and viewer reading state remain separate implementations.

Next route type generation completed for the local, development and Oracle build directories. None advertises either retired API prefix. TypeScript exited successfully. The retained Reader library tests passed 2/2. The [frozen web build](https://github.com/tetrisgm/TextText/commit/75e860fd) served `texttext-oracle-20261201T105920Z-75e860fd`. All six anonymous GET and POST requests to the three retired families returned 404. Canonical public RSS returned an RSS 2.0 document. An owner imported one subscription into a nested disposable folder, repeated the request and exported one matching URL. Anonymous import and export were refused. The subscription subtree went to recoverable Trash and the fixture token was revoked.
