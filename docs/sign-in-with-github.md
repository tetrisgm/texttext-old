# GitHub sign-in

TextText supports GitHub as an account sign-in provider through Auth.js. It requests the user's profile and verified email for authentication and account linking. The repository installation and backup integration has been retired; it is not required for sign-in.

Configure `AUTH_GITHUB_ID` and `AUTH_GITHUB_SECRET` for the OAuth client. The callback URL is `/api/auth/callback/github` on the TextText origin. In Auth.js, the provider is enabled only when both values are present. GitHub account subjects are stored as `github:<numeric account id>` in `user_identities`.

The GitHub provider remains available in `/signin` and the Account sign-in methods settings when configured. Repository IDs used by project bindings and TextPack import/export are separate from GitHub OAuth and remain unchanged.
