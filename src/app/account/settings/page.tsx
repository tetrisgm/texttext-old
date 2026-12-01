import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/session";
import { getUserIdBySub, getVaultAccountProfile, getVaultWorkspaceIdentity } from "@/lib/store";
import { isUuid } from "@/lib/permissions";
import { AgentInstructionsSettings } from "@/components/workspace/AgentInstructionsSettings";
import { WorkspaceName } from "./WorkspaceName";
import { DeleteAccount } from "./DeleteAccount";
import styles from "./settings.module.css";
import "@/styles/connect.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Account settings", robots: { index: false, follow: false } };

export default async function AccountSettings({ searchParams }: {
  searchParams: Promise<{ account?: string | string[]; workspace?: string | string[] }>;
}) {
  const { account, workspace } = await searchParams;
  if (typeof account !== "string" || !isUuid(account)) notFound();
  const workspaceId = typeof workspace === "string" && isUuid(workspace) ? workspace : null;
  const accountQuery = new URLSearchParams({ account });
  const returnQuery = new URLSearchParams(accountQuery);
  if (workspaceId) returnQuery.set("workspace", workspaceId);
  const user = await getCurrentUser();
  if (!user) redirect(`/signin?callbackUrl=${encodeURIComponent(`/account/settings?${returnQuery}`)}`);
  const userId = await getUserIdBySub(user.sub);
  if (userId !== account) return <main className="applecms connect-shell"><section className="connect-main">
    <h1 className="connect-title">Different account</h1>
    <p className="connect-lede">This browser is signed in to a different TextText account. Open this page in the browser profile you use for this workspace.</p>
  </section></main>;

  const [profile, currentWorkspace] = await Promise.all([
    getVaultAccountProfile(userId),
    workspaceId ? getVaultWorkspaceIdentity(workspaceId) : null,
  ]);
  if (!profile) notFound();
  const ownedWorkspace = currentWorkspace?.ownerId === userId ? currentWorkspace : null;
  return <main className="applecms connect-shell">
    <div className="connect-main">
      <h1 className="connect-title">Account settings</h1>
      <p className="connect-lede">{profile.email || profile.name || "Your TextText account"}</p>
      <nav className={styles.links} aria-label="Account management">
        <a href={`/account/sign-in-methods?${accountQuery}`}>Ways to sign in</a>
        <a href={`/connect?${accountQuery}`}>Connected apps and project memory</a>
      </nav>
      {ownedWorkspace && <section className="connect-section" aria-labelledby="workspace-settings">
        <h2 className="connect-section-title" id="workspace-settings">Workspace</h2>
        <WorkspaceName key={ownedWorkspace.id} workspace={ownedWorkspace} accountId={account} />
        <AgentInstructionsSettings key={ownedWorkspace.id} handle={ownedWorkspace.handle} workspaceId={ownedWorkspace.id} accountId={account} />
      </section>}
      <DeleteAccount key={account} accountId={account} />
    </div>
  </main>;
}
