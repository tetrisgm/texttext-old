import { createContext, useContext, useEffect, useState } from "react";
import { vaultRequest } from "./bridge";

export const PersonalReadingScope = createContext<string | null>(null);
const empty: ReadonlySet<string> = new Set();
const batchSize = 200;

/** Read state is account-private. Only stable file IDs cross the transport. */
export function usePersonalReading(itemIds: readonly string[]) {
  const scope = useContext(PersonalReadingScope);
  const key = JSON.stringify([...new Set(itemIds)].sort());
  const [state, setState] = useState<{ scope: string; key: string; readIds: ReadonlySet<string>; error: string }>();
  useEffect(() => {
    if (!scope) return;
    const ids = JSON.parse(key) as string[];
    const controller = new AbortController();
    void (async () => {
      const readIds = new Set<string>();
      for (let i = 0; i < ids.length; i += batchSize) {
        const response = await vaultRequest<{ readIds: string[] }>("personalReadList", { itemIds: ids.slice(i, i + batchSize) }, controller.signal);
        for (const id of response.readIds) readIds.add(id);
      }
      if (!controller.signal.aborted) setState({ scope, key, readIds, error: "" });
    })().catch(error => {
      if (!controller.signal.aborted) setState({ scope, key, readIds: empty, error: error instanceof Error ? error.message : "Reading status is unavailable." });
    });
    return () => controller.abort();
  }, [scope, key]);
  const current = state?.scope === scope && state?.key === key ? state : undefined;
  const ready = Boolean(scope && current && !current.error);
  const setRead = async (itemId: string, isRead: boolean) => {
    if (!ready || !itemIds.includes(itemId)) throw new Error("Reading status is unavailable.");
    const { isRead: saved } = await vaultRequest<{ isRead: boolean }>("personalReadSet", { itemId, isRead });
    if (saved !== isRead) throw new Error("Reading status could not be saved.");
    setState(previous => {
      if (previous?.scope !== scope || previous.key !== key) return previous;
      const readIds = new Set(previous.readIds);
      if (saved) readIds.add(itemId);
      else readIds.delete(itemId);
      return { ...previous, readIds };
    });
  };
  return { readIds: current?.readIds ?? empty, ready, error: current?.error ?? "", setRead };
}
