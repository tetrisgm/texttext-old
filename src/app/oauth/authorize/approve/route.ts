import { getCurrentUser } from "@/lib/session";
import { getUserIdBySub } from "@/lib/store";
import { resolveOwnedWorkspace } from "@/lib/workspace";
import {
  OAuthRequestError,
  allowInsecureLocalhostOAuthRedirects,
  authorizationErrorRedirect,
  authorizationSuccessRedirect,
  issueOAuthAuthorizationCode,
  validateOAuthAuthorizationParams,
} from "@/lib/oauth";
import { canApproveCodexPrivateMemory, codexPrivateMemoryAccountBinding, loadOAuthClients } from "../../clients";
import { publicOrigin } from "@/lib/mcp/origin";

export const dynamic = "force-dynamic";

function toUrlSearchParams(formData: FormData): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of formData.entries()) {
    if (typeof value !== "string") {
      throw new OAuthRequestError("invalid_request", "form fields must be text");
    }
    if (key !== "decision" && key !== "private_memory_account") params.append(key, value);
  }
  return params;
}

function authorizePath(params: URLSearchParams): string {
  const query = params.toString();
  return `/oauth/authorize${query ? `?${query}` : ""}`;
}

function redirectResponse(location: string, request: Request): Response {
  // Response.redirect() marks its headers immutable, so setting Cache-Control
  // on it throws (TypeError: immutable) and the approval 500s. Build the
  // redirect by hand instead.
  return new Response(null, {
    status: 303,
    headers: {
      Location: new URL(location, publicOrigin(request)).toString(),
      "Cache-Control": "no-store",
    },
  });
}

function isSameOriginPost(request: Request): boolean {
  const expectedOrigin = publicOrigin(request);
  const origin = request.headers.get("origin");
  if (origin) return origin === expectedOrigin;

  const referer = request.headers.get("referer");
  if (!referer) return false;
  try {
    return new URL(referer).origin === expectedOrigin;
  } catch {
    return false;
  }
}

function redirectOAuthError(
  request: Request,
  redirectUri: string | undefined,
  error: OAuthRequestError,
  state?: string,
): Response {
  if (!redirectUri) {
    return Response.json(
      { error: error.code, error_description: error.message },
      { status: error.status },
    );
  }
  return redirectResponse(
    authorizationErrorRedirect(redirectUri, error, state, publicOrigin(request)),
    request,
  );
}

export async function POST(request: Request) {
  if (!isSameOriginPost(request)) {
    return Response.json(
      {
        error: "invalid_request",
        error_description: "authorization approval must be same-origin",
      },
      { status: 400 },
    );
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return Response.json(
      { error: "invalid_request", error_description: "invalid form body" },
      { status: 400 },
    );
  }

  let params: URLSearchParams;
  try {
    params = toUrlSearchParams(formData);
  } catch (cause) {
    const error =
      cause instanceof OAuthRequestError
        ? cause
        : new OAuthRequestError("invalid_request", "invalid approval request");
    return Response.json(
      { error: error.code, error_description: error.message },
      { status: error.status },
    );
  }

  const user = await getCurrentUser();
  if (!user) {
    return redirectResponse(
      `/signin?callbackUrl=${encodeURIComponent(authorizePath(params))}`,
      request,
    );
  }

  let clients;
  try {
    clients = await loadOAuthClients(params.get("client_id"));
  } catch {
    return Response.json({ error: "temporarily_unavailable" }, { status: 503 });
  }
  const validation = validateOAuthAuthorizationParams(params, {
    clients,
    allowInsecureLocalhost: allowInsecureLocalhostOAuthRedirects(),
    expectedResource: `${publicOrigin(request)}/api/mcp`,
  });
  if (!validation.ok) {
    return redirectOAuthError(
      request,
      validation.redirectUri,
      validation.error,
      validation.state,
    );
  }

  const decisions = formData.getAll("decision");
  const decision = decisions.length === 1 ? decisions[0] : null;
  const enablePrivateMemory = decision === "approve-private-memory";
  if (decision !== "approve" && !enablePrivateMemory) {
    return redirectOAuthError(
      request,
      validation.request.redirectUri,
      new OAuthRequestError("access_denied", "authorization was denied"),
      validation.request.state,
    );
  }

  if (enablePrivateMemory) {
    const bindings = formData.getAll("private_memory_account");
    if (!canApproveCodexPrivateMemory(validation.request) || bindings.length !== 1 ||
        bindings[0] !== codexPrivateMemoryAccountBinding(user.sub)) {
      return redirectOAuthError(request, validation.request.redirectUri,
        new OAuthRequestError("access_denied", "private project memory was not approved for this account"),
        validation.request.state);
    }
  }

  try {
    await resolveOwnedWorkspace(user);
    const userId = await getUserIdBySub(user.sub);
    if (!userId) {
      throw new OAuthRequestError("server_error", "could not resolve user", 500);
    }

    const issued = await issueOAuthAuthorizationCode({
      userId,
      clientId: validation.request.clientId,
      redirectUri: validation.request.redirectUri,
      codeChallenge: validation.request.codeChallenge,
      scope: validation.request.scope,
      resource: validation.request.resource,
      ...(enablePrivateMemory ? { enablePrivateMemory: true } : {}),
    });

    return redirectResponse(
      authorizationSuccessRedirect(
        validation.request.redirectUri,
        issued.code,
        validation.request.state,
        // RFC 9207: name the issuer so a client with several authorization
        // servers can tell which one answered.
        publicOrigin(request),
      ),
      request,
    );
  } catch (cause) {
    const error =
      cause instanceof OAuthRequestError
        ? cause
        : new OAuthRequestError(
            "server_error",
            "could not issue authorization code",
            500,
          );
    return redirectOAuthError(
      request,
      validation.request.redirectUri,
      error,
      validation.request.state,
    );
  }
}
