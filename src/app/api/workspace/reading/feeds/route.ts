import { listFeedConnections } from "@/lib/reading/connections.server";
import { feedErrorResponse, handleFrom, json, jsonError, requireReader } from "../_shared";

export const dynamic = "force-dynamic";

/** GET ?handle=  -> every connection in the workspace, endpoints redacted. */
export async function GET(request: Request) {
  const handle = handleFrom(request);
  if (!handle) return jsonError("Missing workspace handle", 400);
  const reader = await requireReader(handle);
  if (!reader.ok) return reader.response;
  try {
    return json({ connections: await listFeedConnections(handle) });
  } catch (error) {
    return feedErrorResponse(error);
  }
}
