"use client";

import { useState } from "react";
import DeleteAccountDialog, { type AccountOverview, type DeleteAccountStage } from "@/components/workspace/DeleteAccountDialog";

export function DeleteAccount({ accountId }: { accountId: string }) {
  const [overview, setOverview] = useState<AccountOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [stage, setStage] = useState<DeleteAccountStage>("idle");

  async function openDialog() {
    if (loading) return;
    setLoading(true);
    setError("");
    setStage("idle");
    try {
      const response = await fetch(`/api/account?${new URLSearchParams({ account: accountId })}`, { cache: "no-store" });
      if (response.status === 404 || response.status === 401) {
        setError("Account details are unavailable. Sign in to this account and try again.");
        return;
      }
      if (!response.ok) throw new Error();
      setOverview(await response.json() as AccountOverview);
    } catch {
      setError("Could not load account deletion details. Try again.");
    } finally {
      setLoading(false);
    }
  }

  async function confirmDeletion(confirmation: string) {
    if (pending) return;
    setPending(true);
    setStage("idle");
    try {
      const response = await fetch("/api/account", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation: "delete-account", confirmation, account: accountId }),
      });
      if (response.status === 404 || response.status === 401) {
        setStage("signedOut");
        return;
      }
      if (!response.ok) throw new Error();
      const result = await response.json() as { ok: boolean; complete: boolean };
      if (!result.ok) throw new Error();
      if (!result.complete) {
        setStage("incomplete");
        return;
      }
      try {
        const { clearWorkspaceStorage } = await import("@/lib/pool/storage");
        await clearWorkspaceStorage();
      } catch {
        // The account is already gone server side.
      }
      window.location.replace("/goodbye");
    } catch {
      setStage("failed");
    } finally {
      setPending(false);
    }
  }

  return <section className="connect-section" aria-labelledby="delete-account-heading">
    <h2 className="connect-section-title" id="delete-account-heading">Delete account</h2>
    <p>Deleting your account permanently removes all hosted workspaces you own and their contents.</p>
    <button className="ac-btn ac-btn-plain ac-danger" type="button" disabled={loading} onClick={() => void openDialog()}>
      {loading ? "Loading account details" : "Delete account"}
    </button>
    {error && <p role="alert">{error}</p>}
    {overview && <DeleteAccountDialog open account={overview} pending={pending} stage={stage}
      onCancel={() => setOverview(null)} onConfirm={confirmDeletion} />}
  </section>;
}
