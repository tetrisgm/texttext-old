import assert from "node:assert/strict";
import { vaultToolDefinitions } from "../src/lib/mcp/vault-contract";

const coreNames = new Set([
  "get_workspace", "recall", "remember", "search", "list_folders", "list_items",
  "read_item", "create_item", "update_item", "append_to_item", "create_folder", "make_view",
]);

const tools = vaultToolDefinitions();
const encoded = JSON.stringify({ tools });
assert.equal(encoded, JSON.stringify({ tools: vaultToolDefinitions() }),
  "The same tool catalog must produce identical serialized definitions.");
const coreTools = tools.filter(tool => coreNames.has(tool.name));
assert.equal(coreTools.length, coreNames.size, "Every proposed core tool must exist.");
console.log(JSON.stringify({
  current: { count: tools.length, bytes: Buffer.byteLength(encoded) },
  proposedCoreOnly: {
    count: coreTools.length,
    bytes: Buffer.byteLength(JSON.stringify({ tools: coreTools })),
    deployable: false,
    missing: "Advanced discovery and dispatch would be required before hiding tools.",
  },
  tools: tools.map(tool => ({ name: tool.name, bytes: Buffer.byteLength(JSON.stringify(tool)) })),
}, null, 2));
