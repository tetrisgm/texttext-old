import NextAuth from "next-auth";
import type { NextAuthConfig, Profile } from "next-auth";
import { cookies } from "next/headers";
import { LINK_INTENT_COOKIE } from "@/lib/link-intent";
import { completeOAuthAccountLink } from "@/lib/oauth-account-link";
import Apple from "next-auth/providers/apple";
import Credentials from "next-auth/providers/credentials";
import GitHub from "next-auth/providers/github";
import Google from "next-auth/providers/google";
import Nodemailer from "next-auth/providers/nodemailer";
import { eq } from "drizzle-orm";
import { createAuthAdapter, sendTextTextVerificationRequest } from "@/lib/auth-email";
import { db } from "@/lib/db/client";
import { isLoopbackHost } from "@/lib/loopback-host";
import { userIdentities, users } from "@/lib/db/schema";

import { resolveAppleClientSecret } from "@/lib/apple-secret";
import { githubSignInConfig } from "@/lib/github/app.server";
import { oauthSubjectFor } from "@/lib/oauth-subject";

const appleClientId = process.env.AUTH_APPLE_ID;
const googleClientId = process.env.AUTH_GOOGLE_ID;
const googleClientSecret = process.env.AUTH_GOOGLE_SECRET;
// GitHub sign-in uses only the OAuth client credentials; repository integration
// is retired and does not participate in account authentication.
const github = githubSignInConfig();
// Email magic links send over plain SMTP (MXroute): a full submission URL
// like smtps://user:pass@host:465 or smtp://user:pass@host:587 (STARTTLS).
const emailServer = process.env.AUTH_EMAIL_SERVER;
const emailFrom =
  process.env.AUTH_EMAIL_FROM ?? "TextText <noreply@texttext.app>";
const authSecret = process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET;
export const LAST_USED_PROVIDER_COOKIE = "wr_last_signin_provider";
export const SIGNIN_EMAIL_COOKIE = "wr_signin_email";
export const SIGNIN_CALLBACK_COOKIE = "wr_signin_callback";
const PROVIDER_HINT_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

export const hasAppleProvider = Boolean(appleClientId && resolveAppleClientSecret());
export const hasGoogleProvider = Boolean(googleClientId && googleClientSecret);
export const hasGithubProvider = Boolean(github);

// Email magic links need verification-token storage, so the adapter (and
// with it the email provider) only exists when the sender is configured too.
// The adapter is otherwise absent on purpose: attaching one reroutes the
// OAuth callback through it (see src/lib/auth-email.ts), and the plain
// Apple-only setup should stay byte-for-byte on the adapterless path.
const adapter =
  emailServer && emailFrom ? createAuthAdapter() : undefined;
export const hasEmailProvider = Boolean(adapter);

/**
 * A dev-only email login for exercising the authenticated flow without the
 * Apple Developer portal.
 *
 * The real ways in are Apple, Google and an emailed link. This is not one of
 * them and must never appear beside them, so it is guarded three ways: it is
 * inert unless AUTH_DEV_LOGIN=1, it is off in Vercel Production, and it is
 * refused for any request that did not arrive on a loopback host.
 *
 * The last guard is the one that does not depend on where this is deployed.
 * The first two are configuration, and configuration is a habit; a dev login
 * is for local development, so serving anything other than localhost is
 * enough on its own to disqualify it.
 */
export { isLoopbackHost };

export const devLoginEnabled =
  process.env.AUTH_DEV_LOGIN === "1" &&
  process.env.VERCEL_ENV !== "production";


export const isAuthConfigured =
  (hasAppleProvider || hasGoogleProvider || hasGithubProvider || hasEmailProvider ||
    devLoginEnabled) &&
  Boolean(authSecret);

function safeHost(url: string): string | null {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

const devProvider = Credentials({
  id: "dev-login",
  name: "Developer login",
  credentials: { email: {}, name: {} },
  authorize: (credentials, request) => {
    // Refuse anywhere that is not the developer's own machine, whatever the
    // environment variables say.
    const host =
      request?.headers?.get?.("x-forwarded-host") ??
      request?.headers?.get?.("host") ??
      (request?.url ? safeHost(request.url) : null);
    if (!isLoopbackHost(host)) return null;
    const email =
      typeof credentials?.email === "string"
        ? credentials.email.trim().toLowerCase()
        : "";
    if (!email) return null;
    const name =
      typeof credentials?.name === "string" && credentials.name.trim()
        ? credentials.name.trim()
        : email.split("@")[0];
    // The id becomes the session sub, standing in for the Apple sub, so each
    // dev email maps to its own user and blog.
    return { id: `dev:${email}`, email, name };
  },
});

const providers = [
  ...(googleClientId && googleClientSecret
    ? [Google({ clientId: googleClientId, clientSecret: googleClientSecret })]
    : []),
  ...(github
    ? [
        GitHub({
          clientId: github.clientId,
          clientSecret: github.clientSecret,
          // A GitHub App ignores scopes; the app's own permissions decide.
          // Asking for none keeps the consent screen honest about it.
          authorization: { params: { scope: "" } },
        }),
      ]
    : []),
  ...(hasEmailProvider
    ? [
        Nodemailer({
          server: emailServer,
          from: emailFrom,
          sendVerificationRequest: sendTextTextVerificationRequest,
        }),
      ]
    : []),
  ...(devLoginEnabled ? [devProvider] : []),
];

// The display name from a raw OAuth profile. Google carries a `name` claim;
// Apple sends the name only once, on first authorization, as a nested `user`
// object, and its own provider mapping falls back to the address so the
// account always has a display name. Mirror that here.
function profileDisplayName(
  profile: Profile,
  provider: string,
): string | undefined {
  if (typeof profile.name === "string" && profile.name) return profile.name;
  const appleUser = (
    profile as {
      user?: { name?: { firstName?: string; lastName?: string } };
    }
  ).user;
  const parts = [
    appleUser?.name?.firstName,
    appleUser?.name?.lastName,
  ].filter((part): part is string => Boolean(part));
  if (parts.length) return parts.join(" ");
  if (provider === "apple" && typeof profile.email === "string") {
    return profile.email;
  }
  return undefined;
}

async function userIdForSessionSub(sub: string): Promise<string | null> {
  if (!db) return null;
  // Identities first: a subject linked to an account resolves through
  // user_identities, and for any identity other than the original one there is
  // no users.appleSub row at all. The fallback keeps sessions minted before
  // the identities backfill working.
  const linked = await db
    .select({ id: userIdentities.userId })
    .from(userIdentities)
    .where(eq(userIdentities.subject, sub))
    .limit(1);
  if (linked[0]) return linked[0].id;
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.appleSub, sub))
    .limit(1);
  return rows[0]?.id ?? null;
}

export function lastUsedProviderLabel(provider: string | undefined): string | null {
  switch (provider) {
    case "apple":
      return "Apple";
    case "google":
      return "Google";
    case "github":
      return "GitHub";
    case "nodemailer":
      return "email";
    case "dev-login":
      return "developer login";
    default:
      return null;
  }
}

async function rememberLastUsedProvider(provider: string): Promise<void> {
  if (!lastUsedProviderLabel(provider)) return;
  try {
    const cookieStore = await cookies();
    cookieStore.set({
      name: LAST_USED_PROVIDER_COOKIE,
      value: provider,
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
      maxAge: PROVIDER_HINT_MAX_AGE_SECONDS,
    });
  } catch (error) {
    console.warn("provider hint cookie write failed", error);
  }
}

const authConfig = {
  providers,
  adapter,
  secret: authSecret,
  session: { strategy: "jwt" },
  trustHost: true,
  // Our /signin owns every sign-in surface; Auth.js never renders its own
  // pages. Errors also land on /signin (?error=), and the email flow's
  // "check your inbox" state lands on /signin/check.
  pages: {
    signIn: "/signin",
    error: "/signin",
    verifyRequest: "/signin/check",
  },
  callbacks: {
    // One stable token.sub per identity, across all providers:
    //   apple  -> raw Apple sub (unchanged, existing users are keyed by it)
    //   google -> "google:<sub>"
    //   github -> "github:<numeric account id>"
    //   email  -> "email:<lowercased address>" (the adapter user id)
    //   dev    -> "dev:<email>" (default token sub from authorize())
    async jwt({ token, user, account, profile }) {
      if (!account && token.sub) {
        token.authenticatedAt ??= (token.iat ?? 0) * 1000;
        const { findAccountTombstone } = await import("@/lib/store");
        const tombstone = await findAccountTombstone(token.sub);
        if (tombstone && (!tombstone.reopenedAt || token.authenticatedAt < tombstone.reopenedAt.getTime())) return null;
      }
      // Connecting a second provider, not signing in as somebody else. The two
      // are byte-identical on the wire, so the difference is established by
      // BOTH halves at once: the signed link-intent cookie a server action
      // minted for the live session, and the surviving session token naming
      // the same user. A cookie alone must never link (a shared machine could
      // carry a stale one into a stranger's sign-in, and after a sign-out
      // there is no token to match); a session alone must never link (that is
      // just someone switching accounts). This runs BEFORE the sub overwrite
      // below, and on success returns the ORIGINAL token: the person stays who
      // they were, with one more way to be them.
      const oauthSubject = account && account.type !== "email" ? oauthSubjectFor(account.provider, account.providerAccountId, profile) : null;
      if (account && account.type !== "email" && oauthSubject) {
        const jar = await cookies();
        const intent = jar.get(LINK_INTENT_COOKIE)?.value;
        if (intent !== undefined) {
          // Never turn a failed explicit link into an unrelated sign-in.
          try {
            const secret = process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET;
            if (!secret) throw new Error("Auth is not configured");
            const { linkIdentityToUser } = await import("@/lib/store");
            const entries = jar.getAll();
            const linkedSession = await completeOAuthAccountLink({ intent, secret,
              cookieHeader: entries.map(({ name, value }) => `${name}=${value}`).join("; "),
              secure: entries.some(({ name }) => name === "__Secure-authjs.session-token" || name.startsWith("__Secure-authjs.session-token.")),
              subject: oauthSubject, link: linkIdentityToUser });
            await rememberLastUsedProvider(account.provider);
            return linkedSession;
          } finally {
            jar.delete(LINK_INTENT_COOKIE);
          }
        }
      }
      if (account?.type === "email") {
        if (user?.id) token.sub = user.id;
      } else if (oauthSubject) {
        token.sub = oauthSubject;
      }
      if (account) {
        await rememberLastUsedProvider(account.provider);
        // Deliberately returning after deleting. This branch runs only when a
        // genuine interactive sign-in produced an account object, which is
        // exactly the signal the fence needs; a stale cookie never reaches it.
        //
        // Order matters. If the previous purge never finished, finish it FIRST
        // and only release the identity once it has, or signing in again would
        // strand the leftover rows forever with nothing left pointing at them.
        if (token.sub) {
          const identity = token.sub;
          try {
            const { findAccountTombstone, clearAccountTombstone } = await import(
              "@/lib/store"
            );
            const tombstone = await findAccountTombstone(identity);
            if (tombstone && !tombstone.reopenedAt) {
              if (!tombstone.completedAt) {
                const { resumeAccountDeletion } = await import(
                  "@/lib/account-deletion"
                );
                if (!(await resumeAccountDeletion(identity))) {
                  throw new Error("previous deletion is still incomplete");
                }
              }
              await clearAccountTombstone(identity);
            }
          } catch (error) {
            console.warn("account tombstone check failed", error instanceof Error ? error.name : "Unknown error");
            return null;
          }
        }
      }
      if (account && profile && account.type !== "email") {
        // With the adapter attached, OAuth tokens seed from adapter rows or
        // stubs; restore the provider profile's identity bits so the token
        // matches what the adapterless flow always produced.
        if (typeof profile.email === "string" && profile.email) {
          token.email = profile.email;
        }
        const name = profileDisplayName(profile, account.provider);
        if (name) token.name = name;
      }
      if (account && token.sub) {
        token.authenticatedAt = Date.now();
        const userId = await userIdForSessionSub(token.sub);
        if (userId) {
          token.userId = userId;
        } else {
          delete token.userId;
        }
      }
      if (token.email === "") delete token.email;
      return token;
    },
    async session({ session, token }) {
      if (session.user && token.sub) {
        session.user.sub = token.sub;
      }
      if (session.user && typeof token.userId === "string") {
        session.user.userId = token.userId;
      }
      return session;
    },
  },
} satisfies NextAuthConfig;

const nextAuth = NextAuth(() => {
  // Auth.js resolves this configuration for each request, including server
  // actions. A persistent server must not keep Apple's six-month JWT forever.
  // Explicit AUTH_APPLE_SECRET overrides retain their existing behavior.
  const appleClientSecret = hasAppleProvider ? resolveAppleClientSecret() : undefined;
  return {
    ...authConfig,
    providers: [
      ...(appleClientId && appleClientSecret
        ? [Apple({ clientId: appleClientId, clientSecret: appleClientSecret })]
        : []),
      ...providers,
    ],
  };
});

function unconfiguredAuthResponse() {
  return Response.json({ error: "Sign-in is not configured." }, { status: 503 });
}

export const handlers = isAuthConfigured
  ? nextAuth.handlers
  : { GET: unconfiguredAuthResponse, POST: unconfiguredAuthResponse };

export const { GET, POST } = handlers;

export async function auth() {
  if (!isAuthConfigured) return null;
  return nextAuth.auth();
}

export const signIn = nextAuth.signIn;
export const signOut = nextAuth.signOut;
