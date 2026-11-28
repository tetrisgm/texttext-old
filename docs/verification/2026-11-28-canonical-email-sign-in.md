# Canonical TextText email sign-in, November 28

Verified the [canonical Oracle release](2026-11-28-canonical-oracle-release.md) at `https://texttext.app`. Fresh Chromium submitted the public email sign-in form once to a unique plus address on the product-owned MXroute mailbox. A read-only IMAP query matched one new verification message by exact recipient, sender and subject. The check fetched only that message by UID. Its callback used the canonical HTTPS origin and successfully established a session in an isolated Chromium context. The session endpoint returned the matching application user identity, and the browser held a Secure, HttpOnly session cookie.

The submission runner timed out before confirming the automatic transition to `/signin/check`. Delivery confirms the form submission reached the sender. A separate direct HTTPS request rendered the check page with its “Check your email” heading. Automatic post-submit feedback remains unverified, and no second message was sent.
