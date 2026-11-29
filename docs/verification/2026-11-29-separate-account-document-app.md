# Separate-account document MCP App

On live build `texttext-oracle-20261129T195508Z-7c846853`, two separate TextText accounts signed in through MXroute. The Chromium reference host used only the recipient's own temporary bearer for its iframe requests. The MCP resource matched the deployed widget bytes, and the public tool catalog declared the widget on `read_item`.

- **Before sharing.** The recipient's explicit workspace/item read was denied. The earlier baseline also reproduced the connector gap after sharing, when the same recipient could open the normal signed-in web link and the embed could not resolve the owner's item.
- **Viewer.** After an exact item viewer grant, the widget displayed the original body and **View only**. It hid **Save changes**. Direct connector and browser writes were denied. A different item and a call without the explicit workspace were also denied. **Open in TextText** opened the exact private note in the recipient's signed-in context.
- **Editor.** The owner changed the same item grant to editor. The already open widget refreshed, saved with the original hash, and reopened the same item. The owner's independent MCP read matched the complete new body and revision. Repeating the exact guarded request returned that revision. A separate stale write was refused.
- **Revocation.** Removing the item grant refused the open widget's refresh, the exact write retry, and subsequent access through the browser link. The owner's saved revision stayed intact. Both temporary bearers returned HTTP 401 after revocation. The fixture proxy and browser closed.

The reference-host trial passed one view, one edit, one retry, and one fallback navigation. The 322 MCP and CLI checks covered the shared selection guard, token scope, ordinary membership, and revocation at commit. [Disposable note](https://texttext.app/vault/ac9ecf21-be75-4cb2-9f81-73e5f8bbe095?item=9013f5aa-d002-4628-8e54-b8782ef9d8a2)
