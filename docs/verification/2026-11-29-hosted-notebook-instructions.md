# Hosted notebook instructions

Chromium opened a disposable signed-in owner workspace on `texttext-oracle-20261129T084857Z-1f8b7cf9`. From a new notebook, **More → Add agent → Teach an instruction** carried the correction from the composer into **Save for this notebook**. The preview showed the destination and exact wording. The hosted write succeeded, and an independent authenticated read returned the saved instruction.

After reopening **Agent instructions**, the revision preview showed the old and new wording. A second save and **Undo last change** returned their expected effective text through the hosted API. Disabling the notebook override returned the original account default. An explicit change to the disposable account default and a second Undo restored the original text. The browser closed with the notebook override disabled.

[Mac build 1317](2026-11-29-mac-notebook-instructions.md) verifies the installed app. [The browser regression](../../src/local-vault/__tests__/notebook-instructions.browser.mjs) covers use once, conflicts, neighboring notebooks and access controls.
