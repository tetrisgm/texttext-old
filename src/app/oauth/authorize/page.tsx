import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { getCurrentUser } from "@/lib/session";
import {
  allowInsecureLocalhostOAuthRedirects,
  authorizationErrorRedirect,
  validateOAuthAuthorizationParams,
} from "@/lib/oauth";
import { canApproveCodexPrivateMemory, codexPrivateMemoryAccountBinding, loadOAuthClients } from "../clients";
import { requestPublicOrigin } from "@/lib/request-origin";
import "@/styles/connect.css";

export const metadata: Metadata = {
  title: "Authorize",
  description: "Authorize a connector to access your workspace.",
};

export const dynamic = "force-dynamic";

interface Props {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

function toUrlSearchParams(
  query: Record<string, string | string[] | undefined>,
): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (Array.isArray(value)) {
      for (const item of value) params.append(key, item);
    } else if (typeof value === "string") {
      params.append(key, value);
    }
  }
  return params;
}

function authorizePath(params: URLSearchParams): string {
  const query = params.toString();
  return `/oauth/authorize${query ? `?${query}` : ""}`;
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="applecms connect-shell">
      <main className="connect-main">{children}</main>
    </div>
  );
}

function ErrorView({ message }: { message: string }) {
  return (
    <Shell>
      <h1 className="connect-title">Authorization failed</h1>
      <p className="connect-lede">{message}</p>
    </Shell>
  );
}

export default async function OAuthAuthorizePage({ searchParams }: Props) {
  const params = toUrlSearchParams((await searchParams) ?? {});
  const origin = requestPublicOrigin(new Request("http://localhost/oauth/authorize", { headers: await headers() }));
  const user = await getCurrentUser();

  if (!user) {
    redirect(
      `/signin?callbackUrl=${encodeURIComponent(authorizePath(params))}`,
    );
  }

  let clients;
  try {
    clients = await loadOAuthClients(params.get("client_id"));
  } catch {
    return <ErrorView message="Connector authorization is temporarily unavailable." />;
  }
  const validation = validateOAuthAuthorizationParams(params, {
    clients,
    allowInsecureLocalhost: allowInsecureLocalhostOAuthRedirects(),
    expectedResource: `${origin}/api/mcp`,
  });

  if (!validation.ok) {
    if (validation.redirectUri) {
      redirect(
        authorizationErrorRedirect(
          validation.redirectUri,
          validation.error,
          validation.state,
          origin,
        ),
      );
    }
    return <ErrorView message={validation.error.message} />;
  }

  const request = validation.request;
  const readOnly = request.scope === "read";
  const offerPrivateMemory = canApproveCodexPrivateMemory(request);

  return (
    <Shell>
      <h1 className="connect-title">Authorize {request.client.name}?</h1>
      <p className="connect-lede">
        <strong>{request.client.name}</strong>{" "}
        {readOnly
          ? "wants read-only access to your workspace. It can view content but cannot create or change it."
          : "wants read/write access to your workspace. It can view, create, and change content."}
      </p>
      <p className="connect-sub">
        Access: {readOnly ? "Read-only" : "Read/write"} ({" "}
        <span className="connect-inline-code">{request.scope}</span>)
      </p>
      <form
        action="/oauth/authorize/approve"
        method="post"
        className="connect-link-actions"
      >
        {offerPrivateMemory && <input type="hidden" name="private_memory_account"
          value={codexPrivateMemoryAccountBinding(user.sub)} />}
        <input type="hidden" name="response_type" value="code" />
        <input type="hidden" name="client_id" value={request.clientId} />
        <input type="hidden" name="redirect_uri" value={request.redirectUri} />
        <input type="hidden" name="scope" value={request.scope} />
        <input type="hidden" name="resource" value={request.resource} />
        <input
          type="hidden"
          name="code_challenge"
          value={request.codeChallenge}
        />
        <input type="hidden" name="code_challenge_method" value="S256" />
        {request.state !== undefined && (
          <input type="hidden" name="state" value={request.state} />
        )}
        {offerPrivateMemory && <p className="connect-sub">
          Private project memory is optional. It lets connected agents recall private project notes
          and save settled decisions across this account. Shared project memory has separate controls.
        </p>}
        <button className="ac-btn ac-btn-filled" type="submit" name="decision" value="approve">
          Authorize
        </button>
        {offerPrivateMemory && <button className="ac-btn ac-btn-gray connect-oauth-memory-approval" type="submit" name="decision" value="approve-private-memory">
          Authorize and enable private project memory
        </button>}
      </form>
      <p className="connect-sub" style={{ marginTop: 16 }}>
        You can revoke the token later from Connect.
      </p>
    </Shell>
  );
}
