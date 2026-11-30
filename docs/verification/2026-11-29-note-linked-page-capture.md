# Note linked-page capture

In the browser fixture, a note with two web links offered **Save linked page** but made no extraction request before a link was chosen. Choosing the second link sent exactly that URL through the existing article extraction request. Text entered while extraction was in flight remained in the note, and **Captured source** showed the returned page separately. A note with one link can save it with a single explicit click.

Focused tests cover plain, inline, reference and autolink URLs, deduplication, exclusion of image and code URLs, and rejection of URLs with embedded credentials. They also cover refusing a removed or concurrently replaced source, preserving the latest title and text, and preserving the body of a URL-only note after a refresh.

The browser fixture used a controlled publisher response.

## Save acknowledgment retest

The local and hosted editor browser fixtures withheld the file write or collaboration acknowledgment. The hosted fixture then separately withheld the saved TextPack read. **Source captured separately** stayed hidden at every barrier. Immediately closing the tab after success left the captured source and exact authored prose in the independent fixture record.

An unconfirmed write displayed **Retry saving page** and retained the pending capture. Retrying saved the same capture without fetching the publisher again. The fixed browser fixtures used controlled save and readback responses.

## Installed acceptance

Build 1332 reached the isolated launch while the Mac was locked. The unchanged fixture was archived in ordinary Trash and its temporary grant was revoked.

Signed Mac build 1333 passed with a fresh disposable note containing two paragraphs and [NASA’s Artemis III article link](https://www.nasa.gov/missions/artemis/nasas-artemis-iii-mission-to-test-future-moon-lander-operations/). **Save linked page** showed confirmed success. Leaving and reopening the same note showed both original paragraphs and the original link. Expanding **Captured source** rendered the NASA article separately.

An independent HTTPS download after quitting the isolated app confirmed the same item ID, 186 bytes of original note body and 9,757 bytes of captured source Markdown. The final 24,284-byte archive had ETag and SHA-256 `a8f4068d8111fff698e8b56b346532799646afecbe3f9591bfddc497c301fe62`. The regular app reopened the owner's My workspace. The temporary grant was revoked, the bearer returned 401, and the captured fixture went to ordinary Trash.
