"use client";

import { useState } from "react";
import { CODEX_MEMORY_SETUP_COMMAND } from "@/lib/agent-integrations";

export function CodexMemorySetup({ memoryEnabled, enableAction }: {
  memoryEnabled: boolean;
  enableAction: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  async function prepare() {
    setBusy(true);
    setStatus("");
    // Clipboard permission is tied to the click. Keep the exact command
    // visible even when the browser asks the user to copy it manually.
    let copied = false;
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(CODEX_MEMORY_SETUP_COMMAND);
        copied = true;
      }
    } catch { /* The command remains visible for manual copying. */ }
    try {
      if (!memoryEnabled) await enableAction();
      setStatus(copied ? "Setup command copied. Run it in Terminal, then review the hook in Codex."
        : "Project memory is enabled. Select the command and copy it into Terminal.");
    } catch {
      setStatus("Could not enable project memory. Reopen Connect with the same account and try again.");
    } finally {
      setBusy(false);
    }
  }

  return <div className="connect-provider">
    <h3 className="connect-section-title">Set up Codex on this Mac</h3>
    <p className="connect-body">Allow connected agents to recall project notes and save settled decisions across this account. The command installs the official TextText plugin and opens TextText to sign in if needed. Codex asks you to review and trust the hook separately. If an earlier TextText build opens without a prompt, choose Sign In in the app.</p>
    <pre className="connect-code"><code>{CODEX_MEMORY_SETUP_COMMAND}</code></pre>
    <button className="ac-btn" type="button" disabled={busy} onClick={() => void prepare()}>
      {memoryEnabled ? "Copy Codex setup command" : "Enable project memory and copy Codex setup"}
    </button>
    {status && <p role="status">{status}</p>}
  </div>;
}
