import type { NativeCaptureRecoveryRecord } from "./native-capture-recovery";
import type { VaultFile } from "./bridge";
import { packIdentity } from "./pack";
import { validateTemplateDefinition } from "@/lib/presentation/schema";
import { validatePortableFolderPath } from "@/lib/vault/portable-folder-path";

/** Recovery reads existing files; it never creates, moves or files a draft. */
export async function inspectCaptureRecovery(record: NativeCaptureRecoveryRecord, context: {
  read: (path: string) => Promise<VaultFile>;
  resolve: (itemId: string) => Promise<{ path: string }>;
  assertCurrent: () => void;
}) {
  context.assertCurrent();
  validatePortableFolderPath(record.snapshot.folder);
  if (record.created) {
    const resolved = await context.resolve(record.created.itemId); context.assertCurrent();
    const file = await context.read(resolved.path); context.assertCurrent();
    if (packIdentity(file.markdown) !== record.created.itemId) throw new Error("The captured item moved or changed identity. Its recovery copy is kept.");
    return { kind: "created" as const, file };
  }
  if (!record.snapshot.look) return { kind: "draft" as const, look: undefined };
  const source = await context.read(record.snapshot.look.path); context.assertCurrent();
  if (source.hash !== record.snapshot.look.hash || !source.templateJSON) throw new Error("The capture's saved template changed. Its recovery copy is kept. Restore the original template before retrying.");
  const template = validateTemplateDefinition(JSON.parse(source.templateJSON));
  return { kind: "draft" as const, look: { kind: "bookmark" as const, source, template } };
}
