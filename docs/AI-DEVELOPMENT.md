> Scope reset, October 23: [Finish TextText](plans/finish-texttext.md) governs future work. This reference describes existing implementation or earlier design, including capabilities scheduled for removal. It does not impose expansion work or verification gates.

## AI provider keys for development

TextText normally uses the provider configured in the current workspace’s AI settings. The workspace stores that key encrypted in PostgreSQL. A fresh server or an empty login Keychain can coexist with a working saved provider on the development Mac. Check the intended TextText workspace’s provider status before asking for a new key. The settings connection test verifies a real generation.

For a development-only override, use the login Keychain service `texttext-dev-anthropic` or `texttext-dev-openai`, account `api-key`. Run `./scripts/dev-with-ai.sh` to use it. The script reads the Keychain through `scripts/dev-secrets.sh` and supplies the development server with `TEXTTEXT_DEV_AI_KEY` in its environment. Keep key values out of commands, logs and files.

For a keyless, deterministic run, use the mock instead:
`node scripts/mock-ai-provider.mjs &` then
`TEXTTEXT_AI_BASE_URL=http://localhost:3999/v1 npm run dev`.

Consoles: <https://console.anthropic.com/settings/keys>,
<https://platform.openai.com/api-keys>.

