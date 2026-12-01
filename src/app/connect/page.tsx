// /connect: where a signed-in owner mints API tokens and picks up the MCP
// and sync recipes. Signed out, it is a quiet sign-in prompt, not a wall.

import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { AccountLinkRequiredError, ensureOwnerBlog, getAccountProjectMemory, getUserIdBySub, setAccountProjectMemory } from "@/lib/store";
import type { Metadata } from "next";
import Link from "next/link";
import { listApiTokensAction } from "@/app/editor/token-actions";
import { SharedProjectMemoryControls } from "@/components/SharedProjectMemoryControls";
import { sharedProjectMemoryAvailable } from "@/lib/vault/shared-memory-feature";
import { validVaultItemId } from "@/lib/vault/folder-identity";
import { isUuid } from "@/lib/permissions";
import { ConnectPanel, ProjectMemoryInstruction } from "@/components/ConnectPanel";
import { CodexMemorySetup } from "@/components/CodexMemorySetup";
import type { ApiTokenSummary } from "@/lib/api-tokens";
import { getCurrentUser } from "@/lib/session";
import { getAdvertisedVersion } from "@/lib/app-release";
import { rootDomainUrl } from "@/lib/site-url";
import "@/styles/connect.css";

// Release builds omit auth credentials. Resolve the signed-in controls at request time.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Connect Claude and Codex",
  description:
    "Connect Claude, Codex, and supported remote agents to TextText.",
};

async function updateProjectMemory(subject: string, accountId: string | null, enabled: boolean) {
  const current = await getCurrentUser();
  if (!current || current.sub !== subject || (accountId && await getUserIdBySub(subject) !== accountId)) {
    throw new Error("Sign in to the same account to change project memory.");
  }
  if (enabled) {
    try { await ensureOwnerBlog(current); }
    catch (error) {
      if (error instanceof AccountLinkRequiredError) redirect("/signin?error=AccountLinkRequired");
      throw error;
    }
  }
  const resolvedAccount = accountId ?? await getUserIdBySub(subject);
  if (!resolvedAccount) throw new Error("Could not open this account’s workspace.");
  await setAccountProjectMemory(resolvedAccount, enabled);
  revalidatePath("/connect");
}

function PublicMacSetupNotice() {
  return (
    <p className="connect-sub">
      Automatic project memory in Codex requires an existing standalone TextText Mac install.
      The public Mac download is currently unavailable.{" "}
      <Link href="/start">Open the web workspace</Link> or{" "}
      <Link href="/docs/ai#remote-client">connect to hosted MCP</Link>.
    </p>
  );
}

export default async function ConnectPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> } = {}) {
  const query = await searchParams;
  const expectedAccount = query?.account;
  const shared = sharedProjectMemoryAvailable() ? query : undefined;
  const sharedWorkspace = typeof shared?.sharedWorkspace === "string" && isUuid(shared.sharedWorkspace) ? shared.sharedWorkspace : undefined;
  const sharedFolder = typeof shared?.sharedFolder === "string" && validVaultItemId(shared.sharedFolder) ? shared.sharedFolder : undefined;
  const sharedActivity = typeof shared?.sharedActivity === "string" && isUuid(shared.sharedActivity) ? shared.sharedActivity : undefined;
  const [user, macRelease] = await Promise.all([getCurrentUser(), getAdvertisedVersion()]);
  const origin = rootDomainUrl().origin;

  if (expectedAccount !== undefined && (typeof expectedAccount !== "string" || !isUuid(expectedAccount))) notFound();
  if (!user && (expectedAccount || (sharedWorkspace && sharedFolder))) {
    const params = new URLSearchParams();
    if (expectedAccount) params.set("account", expectedAccount);
    if (sharedWorkspace && sharedFolder) {
      params.set("sharedWorkspace", sharedWorkspace);
      params.set("sharedFolder", sharedFolder);
      if (sharedActivity) params.set("sharedActivity", sharedActivity);
    }
    const back = `/connect?${params}${sharedWorkspace && sharedFolder ? "#shared-project-memory" : ""}`;
    redirect(`/signin?callbackUrl=${encodeURIComponent(back)}`);
  }
  if (!user) {
    return (
      <div className="applecms connect-shell">
        <main className="connect-main connect-onboarding">
          <h1 className="connect-title">Connect your agent</h1>
          <p className="connect-lede">
            Give Claude Code or Codex CLI access to your project notes. A new session can pick up a decision where the last one left off.
          </p>
          {!macRelease && <PublicMacSetupNotice />}
          <form action="/api/auth/signin" method="get">
            <input type="hidden" name="callbackUrl" value="/connect#connect-native-cli" />
            <button className="ac-btn ac-btn-filled" type="submit">
              Sign in to connect
            </button>
          </form>
          <p className="connect-sub" style={{ marginTop: 16 }}>
            The setup guide explains the in-app assistant, standalone Mac
            plugins, and hosted MCP separately.{" "}
            <Link href="/docs/ai">Read the complete setup guide</Link>.
          </p>
        </main>
      </div>
    );
  }

  // A signed-in user without a users row yet (never opened the editor) has
  // no tokens; the list degrades to empty instead of failing the page.
  const accountId = await getUserIdBySub(user.sub);
  if (expectedAccount !== undefined && accountId !== expectedAccount) {
    return <main className="applecms connect-shell"><section className="connect-main">
      <h1 className="connect-title">Different account</h1>
      <p className="connect-lede">This browser is signed in to a different TextText account. Open this page in the browser profile you use for this workspace.</p>
    </section></main>;
  }
  const subject = user.sub;
  const memoryEnabled = accountId ? await getAccountProjectMemory(accountId) : false;
  async function saveMemoryPreference() {
    "use server";
    await updateProjectMemory(subject, accountId, !memoryEnabled);
  }
  async function enableMemoryForCodex() {
    "use server";
    await updateProjectMemory(subject, accountId, true);
  }
  let tokens: ApiTokenSummary[] = [];
  const [tokenResult] = await Promise.allSettled([listApiTokensAction(expectedAccount)]);
  if (tokenResult.status === "fulfilled") tokens = tokenResult.value;

  return (
    <div className="applecms connect-shell">
      <main className="connect-main connect-onboarding">
        <Link className="connect-back" href="/start">← Workspace</Link>
        <h1 className="connect-title">Connect your agent</h1>
        <p className="connect-lede">
          Work in Claude Code or Codex CLI and keep the decisions, sources, and next steps in your workspace.
        </p>
        {!macRelease && <PublicMacSetupNotice />}
        {accountId && sharedWorkspace && sharedFolder && <SharedProjectMemoryControls workspaceId={sharedWorkspace} folderId={sharedFolder}
          accountId={accountId} activityId={sharedActivity}
          connections={tokens.filter(token => !token.authorizationExpired && token.kind !== "app")
            .map(token => ({ id: token.projectScopeConnectionId ?? token.id, name: token.name, canWrite: token.scopes?.split(/\s+/).includes("sync") ?? false }))} />}
        <ConnectPanel initialTokens={tokens} expectedAccountId={expectedAccount} origin={origin} memoryEnabled={memoryEnabled}>
          <section className="connect-section connect-memory" aria-labelledby="project-memory-heading">
            <h2 className="connect-section-title" id="project-memory-heading">Project memory</h2>
            <p>{memoryEnabled ? "You allow connected agents to remember decisions and task changes across your projects. Each agent has its own setup." : "Let your agents bring back decisions and open work when you return to a project. Tentative ideas can stay in the conversation."}</p>
            {memoryEnabled && <p>To save only when asked in a specific notebook, open its Agent instructions menu.</p>}
            {!accountId && <p>Enabling project memory also creates your TextText workspace.</p>}
            <form action={saveMemoryPreference}>
              <button className="ac-btn" type="submit">{memoryEnabled ? "Turn off project memory" : "Enable project memory"}</button>
            </form>
            <CodexMemorySetup memoryEnabled={memoryEnabled} enableAction={enableMemoryForCodex} />
            <details className="connect-provider">
              <summary>Optional instructions for your agent</summary>
              <p className="connect-body">
                If your client needs standing instructions, copy this instruction or install the{" "}
                <Link href="/docs/ai#local-agent">TextText project-memory skill</Link>.
              </p>
              <ProjectMemoryInstruction />
            </details>
          </section>
        </ConnectPanel>
      </main>
    </div>
  );
}
