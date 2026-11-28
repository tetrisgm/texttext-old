# Production dependency audit · November 28

`npm audit --omit=dev --json` initially reported seven runtime vulnerabilities: one critical, two high, three moderate and one low. The direct packages were Next.js 16.3.8, Nodemailer 10.0.13, undici 6.29.0, Zod 4.4.3, fast-xml-parser 5.11.1, and the resulting `next-auth`/`@auth/core` chain. This is an installed-dependency audit, not a claim that every vulnerable code path was reachable in TextText.

Updated the five direct packages to fixed versions: Next.js 16.4.6, Nodemailer 10.6.1, undici 6.29.1, Zod 4.6.7 and fast-xml-parser 5.12.1. The production audit now reports zero vulnerabilities. The production web build passed, the Chromium and WebKit Apple callback browser check passed, and 53 focused auth email, feed parser and MCP HTTP tests passed. These checks do not substitute for a live Oracle deployment and client readback; the host is currently unreachable from this Mac and the NAS.
