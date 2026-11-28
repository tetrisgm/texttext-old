import { REQUEST_ADD_ITEM_AGENT_EVENT } from "./agent-task";

export function ParticipantsRow({ postId }: { postId?: string | null; handle?: string; canReviewChanges?: boolean }) {
  if (!postId) return null;
  // Actual people/presence are owned by CollaborativeVaultEditor. An available
  // agent action does not establish an editing session or an active agent.
  return <div className="vault-local-participants" role="group" aria-label="In-app assistant">
    <button type="button" className="vault-local-add-agent" aria-label="Ask assistant"
      onClick={() => window.dispatchEvent(new CustomEvent(REQUEST_ADD_ITEM_AGENT_EVENT))}>
      Ask assistant
    </button>
  </div>;
}
