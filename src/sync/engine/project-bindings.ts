import { createHash } from "node:crypto";
import path from "node:path";
import { validVaultItemId } from "@/lib/vault/folder-identity";

export type ProjectBinding = {
  projectId: string;
  locator: string;
  recordProjectId: string;
  folderId: string;
};

type Registry = { version: 1; owners: Record<string, ProjectBinding[]> };
type Control = {
  control: string;
  read: (file: string) => Promise<Buffer | null>;
  write: (file: string, data: string) => Promise<void>;
};
const digest = (value: string[]) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const projectUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const registryName = "project-bindings.json";

export function projectIdentity(workspaceId: string, ownerId: string, locator: string) {
  if (projectUUID.test(locator)) return locator;
  const seed = digest(["texttext-project", workspaceId, ownerId, locator]);
  return `${seed.slice(0, 8)}-${seed.slice(8, 12)}-4${seed.slice(13, 16)}-8${seed.slice(17, 20)}-${seed.slice(20, 32)}`;
}

async function registry(io: Control) {
  const raw = await io.read(path.join(io.control, registryName));
  if (!raw) return { version: 1, owners: {} } as Registry;
  const parsed = JSON.parse(raw.toString()) as Registry;
  if (parsed?.version !== 1 || !parsed.owners || typeof parsed.owners !== "object" || Array.isArray(parsed.owners)) throw new Error("Invalid project bindings");
  return parsed;
}
const ownerKey = (ownerId: string) => digest(["owner", ownerId]);

function ownerBindings(saved: Registry, ownerId: string) {
  const bindings = saved.owners[ownerKey(ownerId)] ?? [];
  if (!Array.isArray(bindings) || bindings.length > 10_000 ||
      bindings.some(binding => !binding || !projectUUID.test(binding.projectId) || typeof binding.folderId !== "string" ||
        !validVaultItemId(binding.folderId) || typeof binding.locator !== "string" || typeof binding.recordProjectId !== "string") ||
      new Set(bindings.map(binding => binding.folderId)).size !== bindings.length ||
      new Set(bindings.map(binding => binding.projectId)).size !== bindings.length ||
      new Set(bindings.map(binding => binding.locator)).size !== bindings.length) {
    throw new Error("Invalid project bindings");
  }
  return bindings;
}

export async function readProjectBindings(io: Control, ownerId: string) {
  return ownerBindings(await registry(io), ownerId);
}

/** Caller holds the workspace writer lock. Replay writes the same binding. */
export async function saveProjectBinding(io: Control, ownerId: string, binding: ProjectBinding) {
  const saved = await registry(io);
  const key = ownerKey(ownerId);
  const bindings = ownerBindings(saved, ownerId);
  const existing = bindings.find(row => row.locator === binding.locator || row.projectId === binding.projectId || row.folderId === binding.folderId);
  if (existing) {
    if (existing.projectId === binding.projectId && existing.folderId === binding.folderId && existing.locator === binding.locator) return;
    throw new Error("The project or folder is already bound.");
  }
  if (bindings.length >= 10_000) throw new Error("Too many project bindings");
  saved.owners[key] = [...bindings, binding];
  await io.write(path.join(io.control, registryName), JSON.stringify(saved));
}
