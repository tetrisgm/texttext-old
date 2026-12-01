# Story link selection ordering

On unmodified `c162907f`, the Chromium control selected the full plain body and replaced and saved it as `Link`. The same regression held the story link action's animation callbacks until after selecting all of the rendered Markdown link. The event trace then showed the failure:

1. Select-all held the full `[Link](<https://example.com/article>)`.
2. The deferred caret event reported anchor `0` and head `37` while the full link was still selected.
3. Releasing the callback collapsed the selection. Native `beforeinput` received an empty selection.
4. Native `input` appended `Heading` to the unchanged Markdown link.

The connected Bold sequence exposed the same ordering. After the queued caret event with offsets 8 and 12, native input replaced only the selected word, producing `Draft **Link**` instead of replacing the whole body.

The editor now places the selection once, during the commit of the exact item, document, and formatted body. A different body, item, or focus owner cancels the placement. The caret event goes to its own surface. Both anchor and head arrive before any later select-all, and only scrolling remains deferred.

The focused fixture passed the forward and backward link cases, Bold, and Heading in both Chromium and WebKit. It verifies event order, exact focus and offsets, the replacement at native input, the visible Markdown, and the acknowledged saved body. The ordinary native-connected fixture passed 10/10 runs through Bold, the Cmd-K command-palette roundtrip, link insertion, and replacement. The document-layout and epoch-adoption browser suites and 151 focused unit tests passed.
