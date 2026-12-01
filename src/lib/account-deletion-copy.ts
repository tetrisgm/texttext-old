import { workspacePublicBaseUrl } from "@/lib/public-paths";

export type AccountDeletionOverview = {
  identities: string[];
  email: string | null;
  username: string | null;
  handle: string;
  workspaceName: string;
  workspaceCount: number;
  documents: number;
  publishedDocuments: number;
  collaborators: number;
  apiTokens: number;
  hasCloudAiKey: boolean;
  confirmationPhrase: string;
};

export function accountDeletionConsequences(
  account: AccountDeletionOverview,
): string[] {
  const consequences: string[] = [];
  if (account.documents > 0) {
    consequences.push(
      `${account.documents} ${account.documents === 1 ? "document is" : "documents are"} deleted, from TextText, with their hosted images, files, and drafts.`,
    );
  }
  if (account.workspaceCount === 1) {
    consequences.push(`The workspace ${account.workspaceName} is deleted, with its folders and Trash.`);
  }
  if (account.workspaceCount > 1) {
    consequences.push(`All ${account.workspaceCount} workspaces you own are deleted, with their folders and Trash.`);
  }
  if (account.publishedDocuments > 0) {
    if (account.workspaceCount === 1) {
      const publicHost = new URL(workspacePublicBaseUrl(account.handle)).host;
      consequences.push(`Published pages at ${publicHost} stop working. That workspace address stays reserved.`);
    } else {
      consequences.push("Published pages in your workspaces stop working. Their workspace addresses stay reserved.");
    }
  }
  consequences.push("Workspaces owned by other people remain available to them.", "Files you saved outside TextText stay on your devices.");
  if (account.collaborators > 0) {
    consequences.push(
      "People you shared your workspaces with lose access. Comments on your documents are deleted.",
    );
  }
  if (account.apiTokens > 0) {
    consequences.push(
      `${account.apiTokens} API ${account.apiTokens === 1 ? "token" : "tokens"} stop working.`,
    );
  }
  if (account.hasCloudAiKey) {
    consequences.push("Your saved cloud AI key is deleted.");
  }
  return consequences;
}
