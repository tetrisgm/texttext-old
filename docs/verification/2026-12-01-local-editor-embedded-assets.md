# Local editor embedded asset retention

The full local browser walkthrough saved the new gallery tag and source URL, but wrote an editor preview URL beginning with `blob:null/` into the image's structured asset source. The pack still held the original `third.png` bytes. On reopen the lightbox read the updated file but could not match its saved image source to the embedded file, so the image and tag inspector were absent.

The local editor now starts from the canonical document. Blob URLs are resolved for display. The dedicated Chromium fixture opens real encoded TextPacks through the local editor, writes through the existing local save bridge, closes the editor, and opens a fresh reader. The old source passed the initial canonical-pack control, saved the edited fields and original binary bytes, then failed the exact asset-path check after saving.

The fixed source preserves `assets/third.png`, the two expected image tags, the exact edited source URL, and the original PNG bytes. A fresh lightbox renders the image and shows the tag and source. A separate story title edit through the same local editor preserves its embedded asset source, Markdown image reference, original bytes, and visible image after reopen.
