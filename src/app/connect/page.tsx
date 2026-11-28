// /connect: where a signed-in owner mints API tokens and picks up the MCP
// and sync recipes. Signed out, it is a quiet sign-in prompt, not a wall.

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { AccountLinkRequiredError, ensureOwnerBlog, getAccountProjectMemory, getUserIdBySub, setAccountProjectMemory } from "@/lib/store";
import type { Metadata } from "next";
import Link from "next/link";
import { listApiTokensAction } from "@/app/editor/token-actions";
import { ConnectPanel, ProjectMemoryInstruction } from "@/components/ConnectPanel";
import type { ApiTokenSummary } from "@/lib/api-tokens";
import { getCurrentUser } from "@/lib/session";
import { rootDomainUrl } from "@/lib/site-url";
import "@/styles/connect.css";

export const metadata: Metadata = {
  title: "Connect Claude and Codex",
  description:
    "Connect Claude, Codex, and supported remote agents to TextText.",
};

export default async function ConnectPage() {
  const user = await getCurrentUser();
  const origin = rootDomainUrl().origin;

  if (!user) {
    return (
      <div className="applecms connect-shell">
        <main className="connect-main">
          <p className="connect-provider-kicker">Agents and integrations</p>
          <h1 className="connect-title">Choose how AI works with TextText</h1>
          <p className="connect-lede">
            Sign in to see the connection paths supported by this edition.
            TextText can host an assistant beside your document or give a
            supported AI client guarded access to the same workspace.
          </p>
          <form action="/api/auth/signin" method="get">
            <input type="hidden" name="callbackUrl" value="/connect" />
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
  const subject = user.sub;
  const memoryEnabled = accountId ? await getAccountProjectMemory(accountId) : false;
  async function saveMemoryPreference() {
    "use server";
    const current = await getCurrentUser();
    if (!current || current.sub !== subject || (accountId && await getUserIdBySub(subject) !== accountId)) {
      throw new Error("Sign in to the same account to change project memory.");
    }
    if (!memoryEnabled) {
      try { await ensureOwnerBlog(current); }
      catch (error) {
        if (error instanceof AccountLinkRequiredError) redirect("/signin?error=AccountLinkRequired");
        throw error;
      }
    }
    const resolvedAccount = accountId ?? await getUserIdBySub(subject);
    if (!resolvedAccount) throw new Error("Could not open this account’s workspace.");
    await setAccountProjectMemory(resolvedAccount, !memoryEnabled);
    revalidatePath("/connect");
  }
  let tokens: ApiTokenSummary[] = [];
  const [tokenResult] = await Promise.allSettled([listApiTokensAction()]);
  if (tokenResult.status === "fulfilled") tokens = tokenResult.value;

  return (
    <div className="applecms connect-shell">
      <main className="connect-main">
        <h1 className="connect-title">Connect</h1>
        <p className="connect-lede">
          Choose a connection supported by this edition. TextText keeps the
          document and its permissions in one workspace while your chosen AI
          handles the conversation.{" "}
          <Link href="/docs/ai">Open the complete setup guide</Link>.
        </p>
        <section aria-labelledby="project-memory-heading">
          <h2 id="project-memory-heading">Project memory</h2>
          <p>Let connected agents remember decisions and task changes across your projects.</p>
          {!accountId && <p>Enabling project memory also creates your TextText workspace.</p>}
          <form action={saveMemoryPreference}>
            <button className="ac-btn" type="submit">{memoryEnabled ? "Turn off project memory" : "Enable project memory"}</button>
          </form>
          <p>
            Give your agent the <Link href="/docs/ai#local-agent">TextText project-memory skill</Link>{" "}
            or add this standing instruction to the agent’s project settings.
            In one connector-only Codex test, it saved zero of one agreed decisions.
          </p>
          <ProjectMemoryInstruction />
        </section>
        <ConnectPanel initialTokens={tokens} origin={origin} />
      </main>
    </div>
  );
}
