# Note linked-page capture

In the browser fixture, a note with two web links offered **Save linked page** but made no extraction request before a link was chosen. Choosing the second link sent exactly that URL through the existing article extraction request. Text entered while extraction was in flight remained in the note, and **Captured source** showed the returned page separately. A note with one link can save it with a single explicit click.

Focused tests cover plain, inline, reference and autolink URLs, deduplication, exclusion of image and code URLs, and rejection of URLs with embedded credentials. They also cover refusing a removed or concurrently replaced source, preserving the latest title and text, and preserving the body of a URL-only note after a refresh.

The browser fixture stubbed the publisher response. The installed app and live publisher fetch were outside this verification.

## Save acknowledgment retest

The local and hosted editor browser fixtures withheld the file write or collaboration acknowledgment. The hosted fixture then separately withheld the saved TextPack read. **Source captured separately** stayed hidden at every barrier. Immediately closing the tab after success left the captured source and exact authored prose in the independent fixture record.

An unconfirmed write displayed **Retry saving page** and retained the pending capture. Retrying saved the same capture without fetching the publisher again. The fixed browser fixtures used controlled save and readback responses.

## Pending installed acceptance

Signed Mac build 1332 launched the isolated test process. macOS was locked and the UI control could not unlock it. The capture interaction remains pending. Independent HTTPS still returned the original fixture revision, with 186 bytes of note body and no captured body. The isolated process exited, and the normal TextText process relaunched. The desktop lock prevented a visual check of the restored workspace. The fixture grant was revoked, its bearer returned 401, and the unchanged note went to ordinary Trash.

After unlocking the Mac, use a fresh disposable workspace note with an original paragraph, a public article link, and a closing paragraph. This trial used [NASA’s Artemis III article](https://www.nasa.gov/missions/artemis/nasas-artemis-iii-mission-to-test-future-moon-lander-operations/). Open the note in signed build 1332, click **Save linked page**, and wait for save confirmation. Leave the note and reopen the same item. Verify both paragraphs and the complete link in the ordinary body, open **Captured source** to see the publisher article, and independently download the saved archive to verify its stable ID, original body and captured source body. Revoke any temporary fixture grant and restore the normal app afterward.

On hosted build `4cf667e2`, an ordinary note linked to two NASA pages. Choosing [Moon Facts](https://science.nasa.gov/moon/facts/) made one live extraction request. The app reported a saved source. I immediately closed the tab and independently reopened the same TextPack. Its authored body remained exactly 228 bytes, with 9,492 bytes of captured source stored separately. A fresh tab opened the exact original URL and displayed the captured source. A second account with an exact-item viewer grant could expand that source. It had no capture or edit controls and made zero extraction requests.

The same release repaired a pre-existing synthetic checkpoint from `b9d00967`. Its previously failing collaboration GET changed from HTTP 422 to 200. The checkpoint stayed in epoch 1, advanced from sequence 1 to 2 once, and preserved the entire 11,242-byte TextPack and ETag. The original link reopened. Both browser sessions closed, fixture grants were revoked, and test items moved to Trash.
