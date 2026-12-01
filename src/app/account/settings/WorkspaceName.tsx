"use client";

import { useState, type FormEvent } from "react";
import { updateBlogNameAction } from "@/app/editor/actions";
import styles from "./settings.module.css";

export function WorkspaceName({ workspace, accountId }: {
  workspace: { id: string; name: string; handle: string };
  accountId: string;
}) {
  const [name, setName] = useState(workspace.name);
  const [savedName, setSavedName] = useState(workspace.name);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const cleanName = name.trim().replace(/\s+/g, " ");
  const canSave = cleanName && cleanName !== savedName && !saving;

  async function saveName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave) return;
    setSaving(true);
    setSaved(false);
    setError("");
    try {
      const result = await updateBlogNameAction(workspace.handle, cleanName, { accountId, workspaceId: workspace.id });
      if (!result.ok) throw new Error(result.error);
      setName(result.name);
      setSavedName(result.name);
      setSaved(true);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save the workspace name.");
    } finally {
      setSaving(false);
    }
  }

  return <form className={styles.nameForm} onSubmit={saveName}>
    <div className={styles.nameRow}>
      <label>Workspace name
        <input value={name} maxLength={80} disabled={saving} onChange={event => { setName(event.currentTarget.value); setSaved(false); }} />
      </label>
      <button className="ac-btn ac-btn-filled" type="submit" disabled={!canSave}>{saving ? "Saving" : "Save name"}</button>
    </div>
    {saved && <p role="status">Workspace name saved.</p>}
    {error && <p role="alert">{error}</p>}
  </form>;
}
