"use client";

import { useState } from "react";
import { CODEX_HOSTED_MEMORY_SETUP_COMMAND, CODEX_MEMORY_SETUP_COMMAND } from "@/lib/agent-integrations";

export function CodexMemorySetup({ memoryEnabled, enableAction }: {
  memoryEnabled: boolean;
  enableAction: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  async function prepare(hosted: boolean) {
    const command = hosted ? CODEX_HOSTED_MEMORY_SETUP_COMMAND : CODEX_MEMORY_SETUP_COMMAND;
    setBusy(true);
    setStatus("");
    // Clipboard permission is tied to the click. Keep the exact command
    // visible even when the browser asks the user to copy it manually.
    let copied = false;
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(command);
        copied = true;
      }
    } catch { /* The command remains visible for manual copying. */ }
    try {
      if (!hosted && !memoryEnabled) await enableAction();
      setStatus(copied
        ? hosted
          ? "Hosted setup command copied. Run it in Terminal, choose your access, then review the hook in Codex."
          : "Setup command copied. Run it in Terminal, then review the hook in Codex."
        : hosted ? "Select the hosted command and copy it into Terminal."
          : "Project memory is enabled. Select the command and copy it into Terminal.");
    } catch {
      setStatus("Could not enable project memory. Reopen Connect with the same account and try again.");
    } finally {
      setBusy(false);
    }
  }

  return <div className="connect-provider" id="codex-project-memory">
    <h3 className="connect-section-title">Set up Codex project memory</h3>
    <p className="connect-body">Allow connected agents to recall project notes and save settled decisions across this account. Review and trust the TextText hook in Codex after setup.</p>
    <h4 className="connect-minor-title">With the TextText Mac app</h4>
    <p className="connect-body">The command installs the plugin and opens TextText for sign-in. If an earlier build opens without a prompt, choose Sign In in the app.</p>
    <pre className="connect-code"><code>{CODEX_MEMORY_SETUP_COMMAND}</code></pre>
    <button className="ac-btn" type="button" disabled={busy} onClick={() => void prepare(false)}>
      {memoryEnabled ? "Copy Codex setup command" : "Enable project memory and copy Codex setup"}
    </button>
    <h4 className="connect-minor-title">Without the TextText Mac app</h4>
    <p className="connect-body">Install the plugin. Choose Authorize and enable private project memory in your browser. For a remote shell without a browser, append <code>--no-browser</code> and follow the callback instructions. If you already have the Mac helper, sign in to that helper to use its project recall.</p>
    <pre className="connect-code"><code>{CODEX_HOSTED_MEMORY_SETUP_COMMAND}</code></pre>
    <button className="ac-btn" type="button" disabled={busy} onClick={() => void prepare(true)}>
      Copy hosted Codex setup command
    </button>
    {status && <p role="status">{status}</p>}
  </div>;
}
