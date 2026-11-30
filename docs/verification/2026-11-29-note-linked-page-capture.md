# Note linked-page capture

In the browser fixture, a note with two web links offered **Save linked page** but made no extraction request before a link was chosen. Choosing the second link sent exactly that URL through the existing article extraction request. Text entered while extraction was in flight remained in the note, and **Captured source** showed the returned page separately. A note with one link can save it with a single explicit click.

Focused tests cover plain, inline, reference and autolink URLs, deduplication, exclusion of image and code URLs, and rejection of URLs with embedded credentials. They also cover refusing a removed or concurrently replaced source, preserving the latest title and text, and preserving the body of a URL-only note after a refresh.

The browser fixture stubbed the publisher response. The installed app and live publisher fetch were outside this verification.
