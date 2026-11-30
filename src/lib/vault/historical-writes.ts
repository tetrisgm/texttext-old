/** Historical exports stay readable after the deployment switches to file storage. */
export function historicalContentWriteResponse(): Response | null {
  if (!process.env.TEXTTEXT_VAULT_ROOT) return null;
  return Response.json({ error: "This workspace stores documents as files. Open the folder in TextText or use the current TextText CLI or agent connection to make changes." }, {
    status: 410, headers: { "Cache-Control": "private, no-store" },
  });
}
