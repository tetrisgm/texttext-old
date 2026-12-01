"use client";

import type { MotionSnapshot } from "@/lib/motion/surface";
import { useSurfaceMotion } from "@/lib/motion/react";
import { useRailResize } from "@/lib/motion/use-rail";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import type {
  ChangeEvent,
  CSSProperties,
  FocusEvent as ReactFocusEvent,
  FormEvent,
  KeyboardEvent as ReactKeyboardEvent,
  ReactNode,
  RefObject,
} from "react";
import { useEscapeLayer } from "@/components/keyboard/CommandLayer";
import { ShortcutTooltip } from "@/components/keyboard/ShortcutTooltip";
import type { AssistantContext } from "./context";
import styles from "./AssistantSidebar.module.css";
import { AssistantContextPicker } from "./AssistantContextPicker";
import { DEFAULT_CONTEXT_CHOICE, type AssistantContextChoice } from "@/lib/ai/context-choice";
import { CollaboratorMark } from "@/components/collab/CollaboratorMark";
import type { AssistantAgentIdentity } from "./agent-identity";
import { AssistantConversationHistory } from "./AssistantConversationHistory";
import type {
  AssistantConversationSummary,
  AssistantPendingConversationSummary,
} from "./conversation-store";
import type { AssistantHistorySyncStatus } from "./conversation-sync";
import type { AssistantModelChoice } from "./model-preference";
import type { AssistantConnectionPreference } from "./model-preference";
import { WorkspaceAssistantSkillLauncher } from "./AssistantSkillLauncher";
import {
  ASSISTANT_SIDEBAR_MAX_WIDTH,
  ASSISTANT_SIDEBAR_MIN_WIDTH,
  type AssistantSidebarState,
} from "./constants";
import { resolveAssistantSidebarDimensions } from "./sidebar-dimensions";
import { AssistantAttachmentList, AssistantHistorySync, DocumentIcon, StopIcon } from "./AssistantRailDetails";
import { assistantComposerPlaceholder } from "./sidebar-copy";

export {
  ASSISTANT_SIDEBAR_DEFAULT_WIDTH,
  ASSISTANT_SIDEBAR_MAX_WIDTH,
  ASSISTANT_SIDEBAR_MIN_WIDTH,
} from "./constants";
export type { AssistantSidebarState } from "./constants";
export { resolveAssistantSidebarDimensions } from "./sidebar-dimensions";

export type { AssistantContext } from "./context";

// 360. The refit narrowed this to 332 to match a set of three-pane
// proportions; nobody asked for the assistant to change, and at 332 its own
// header truncates to "Chat with Co...". The rail is not ours to retune
// (owner, 2026-09-04).
export type AssistantSidebarLayout = "auto" | "inline" | "overlay";

export type AssistantAttachment = {
  file?: File;
  id: string;
  name: string;
  size?: number;
  type?: string;
  /** A real TextText item added as bounded prompt context. */
  workspaceItemId?: string;
  detail?: string;
};

export type AssistantWorkspaceContextItem = {
  id: string;
  name: string;
  detail: string;
};

export type AssistantComposerSubmission = {
  text: string;
  attachments: readonly AssistantAttachment[];
};

export type AssistantSidebarProps = {
  /** The conversation context key; the static shell peeks at the replica with it. */
  contextKey?: string;
  /** Owner-scoped workspace used to load reusable skill names and shortcuts. */
  workspaceHandle?: string;
  agent?: AssistantAgentIdentity | null;
  state: AssistantSidebarState;
  onStateChange: (state: AssistantSidebarState) => void;
  /** Clears the transcript for where the person is, without moving them. */
  onNewConversation?: () => void;
  /** Whether there is anything to clear. */
  hasConversation?: boolean;
  conversations?: readonly AssistantConversationSummary[];
  activeConversationId?: string | null;
  onOpenConversation?: (conversationId: string) => void;
  onSearchConversations?: (
    query: string,
  ) => readonly AssistantConversationSummary[];
  onToggleConversationPinned?: (conversationId: string) => void;
  onDeleteConversation?: (conversationId: string) => void;
  modelChoices?: readonly AssistantModelChoice[];
  selectedModel?: string | null;
  onModelChange?: (model: string) => void;
  connectionPreference?: AssistantConnectionPreference;
  nativeConnectionAvailable?: boolean;
  onChooseConnection?: (choice: AssistantConnectionPreference) => void;
  width: number;
  onWidthChange: (width: number) => void;
  composerValue: string;
  onComposerChange: (value: string) => void;
  onSubmit: (submission: AssistantComposerSubmission) => void;
  onCancel?: () => void;
  onFilesSelected: (files: readonly File[]) => void;
  onRemoveAttachment: (attachment: AssistantAttachment) => void;
  attachments?: readonly AssistantAttachment[];
  initialContextPickerOpen?: boolean;
  onDismissContextPicker?: () => void;
  availableContextItems?: readonly AssistantWorkspaceContextItem[];
  onAddContextItem?: (item: AssistantWorkspaceContextItem) => void;
  contextChoice?: AssistantContextChoice;
  onContextChoiceChange?: (choice: AssistantContextChoice) => void;
  hasSelection?: boolean;
  context?: AssistantContext | null;
  children?: ReactNode;
  layout?: AssistantSidebarLayout;
  minWidth?: number;
  maxWidth?: number;
  resizeStep?: number;
  title?: string;
  historySyncStatus?: AssistantHistorySyncStatus | null;
  onRetryHistorySync?: () => void;
  ariaLabel?: string;
  contentLabel?: string;
  composerLabel?: string;
  composerPlaceholder?: string;
  accept?: string;
  attachmentDisabled?: boolean;
  attachmentTitle?: string;
  multiple?: boolean;
  maxComposerLength?: number;
  submitOnEnter?: boolean;
  disabled?: boolean;
  submitDisabled?: boolean;
  submitting?: boolean;
  /** Shows a pulsing badge on the launcher while background jobs run. */
  launcherBusy?: boolean;
  /** Owner decisions waiting anywhere in this workspace. */
  pendingCount?: number;
  pendingConversations?: readonly AssistantPendingConversationSummary[];
  onOpenPendingConversation?: (
    conversation: AssistantPendingConversationSummary,
  ) => void;
  panelId?: string;
  className?: string;
  style?: CSSProperties;
  motionSnapshot?: RefObject<MotionSnapshot | null>;
  edgePeeking?: boolean;
  onEdgePeekEngage?: () => void;
};

const EMPTY_ATTACHMENTS: readonly AssistantAttachment[] = [];
const EMPTY_CONTEXT_ITEMS: readonly AssistantWorkspaceContextItem[] = [];

function classNames(...classes: Array<string | false | null | undefined>) {
  return classes.filter(Boolean).join(" ");
}

function positiveNumber(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function isAssistantToggleShortcut(
  event: Pick<
    KeyboardEvent,
    "altKey" | "ctrlKey" | "key" | "metaKey" | "shiftKey"
  >,
): boolean {
  return (
    !event.altKey &&
    event.shiftKey &&
    (event.metaKey || event.ctrlKey) &&
    event.key.toLowerCase() === "a"
  );
}



export function AssistantSidebar({
  contextKey,
  workspaceHandle,
  agent,
  state,
  onStateChange,
  onNewConversation,
  hasConversation = false,
  conversations = [],
  activeConversationId = null,
  onOpenConversation,
  onSearchConversations,
  onToggleConversationPinned,
  onDeleteConversation,
  modelChoices = [],
  selectedModel = null,
  onModelChange,
  connectionPreference,
  nativeConnectionAvailable = false,
  onChooseConnection,
  width,
  onWidthChange,
  motionSnapshot,
  composerValue,
  onComposerChange,
  onSubmit,
  onCancel,
  onFilesSelected,
  onRemoveAttachment,
  attachments = EMPTY_ATTACHMENTS,
  initialContextPickerOpen = false,
  onDismissContextPicker,
  availableContextItems = EMPTY_CONTEXT_ITEMS,
  onAddContextItem,
  contextChoice = DEFAULT_CONTEXT_CHOICE,
  onContextChoiceChange,
  hasSelection = false,
  context,
  children,
  layout = "auto",
  minWidth = ASSISTANT_SIDEBAR_MIN_WIDTH,
  maxWidth = ASSISTANT_SIDEBAR_MAX_WIDTH,
  resizeStep = 16,
  title = "Assistant",
  historySyncStatus,
  onRetryHistorySync,
  ariaLabel,
  contentLabel,
  composerLabel = "Message assistant",
  composerPlaceholder,
  accept,
  attachmentDisabled = false,
  attachmentTitle = "Add attachment",
  multiple = true,
  maxComposerLength,
  submitOnEnter = true,
  disabled = false,
  submitDisabled = false,
  submitting = false,
  launcherBusy = false,
  pendingCount = 0,
  pendingConversations = [],
  onOpenPendingConversation,
  panelId: panelIdProp,
  className,
  style,
}: AssistantSidebarProps) {
  const generatedPanelId = useId();
  const titleId = useId();
  const fileInputId = useId();
  const panelId = panelIdProp ?? `assistant-sidebar-${generatedPanelId}`;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);

  // Wheel over the rail's empty background must not go dead: when nothing
  // inside the rail can consume the scroll, hand it to the document pane.
  // "Wherever I am in the body is actionable" (owner, 2026-09-02) - a
  // mostly-empty pinned rail beside the document reads as page margin, and a
  // wheel that does nothing there feels broken.
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.deltaY) return;
      let el: Element | null =
        event.target instanceof Element ? event.target : null;
      while (el && panel.contains(el)) {
        if (el.scrollHeight > el.clientHeight + 1) {
          const canUp = event.deltaY < 0 && el.scrollTop > 0;
          const canDown =
            event.deltaY > 0 &&
            el.scrollTop < el.scrollHeight - el.clientHeight - 1;
          if (canUp || canDown) return;
        }
        if (el === panel) break;
        el = el.parentElement;
      }
      const reader = document.querySelector(".post-editor-content");
      if (reader instanceof HTMLElement) {
        reader.scrollTop +=
          event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      }
    };
    panel.addEventListener("wheel", onWheel, { passive: true });
    return () => panel.removeEventListener("wheel", onWheel);
  }, []);
  const previousStateRef = useRef(state);
  const focusOnOpenRef = useRef(true);
  const pointerWithinRef = useRef(false);
  const [focusWithin, setFocusWithin] = useState(false);
  const [viewportWidth, setViewportWidth] = useState<number | null>(null);
  const [pendingOpen, setPendingOpen] = useState(false);
  const pickerThread = activeConversationId ?? contextKey ?? "context";
  const [openPickerThread, setOpenPickerThread] = useState<string | null>(initialContextPickerOpen ? pickerThread : null);
  // Adopt the newly hydrated conversation without dropping the initial open request.
  if (initialContextPickerOpen && activeConversationId && openPickerThread === contextKey) setOpenPickerThread(activeConversationId);
  const contextPickerOpen = openPickerThread === pickerThread;
  const setContextPickerOpen = (open: boolean) => { setOpenPickerThread(open ? pickerThread : null); if (!open) onDismissContextPicker?.(); };
  const contextControlsRef = useRef<HTMLDivElement>(null);

  const { resolvedMaxWidth, resolvedMinWidth, resolvedWidth } =
    resolveAssistantSidebarDimensions({
      availableWidth: viewportWidth,
      maxWidth,
      minWidth,
      width,
    });
  const resolvedResizeStep = positiveNumber(resizeStep, 16);
  const resolvedComposerPlaceholder =
    composerPlaceholder ?? assistantComposerPlaceholder(context);
  // The rail is open or it is closed; there is nothing else. A floating
  // third state (an overlay that covered the page, plus a hover-peek that
  // opened it uninvited) is what made the layout read as chaos: the panel
  // over the sort controls, the toggle over the search bar, two surfaces
  // fighting for the same pixels. "open" survives in the type only so old
  // saved values still parse; it means open.
  const visible = state !== "hidden";
  const revealed = visible;
  useSurfaceMotion(panelRef, visible, { path: "rail", skipInitial: true, snapshot: motionSnapshot });
  const resizeMotion = useRailResize(panelRef, resolvedWidth, resolvedMinWidth, resolvedMaxWidth, onWidthChange);
  const canSubmit =
    !disabled &&
    !submitDisabled &&
    !submitting &&
    (composerValue.trim().length > 0 || attachments.length > 0);
  const rootStyle = {
    ...style,
    "--assistant-sidebar-width": `${resolvedWidth}px`,
    "--assistant-sidebar-min-width": `${resolvedMinWidth}px`,
    "--assistant-sidebar-max-width": `${resolvedMaxWidth}px`,
  } as CSSProperties;

  const showAssistant = useCallback(() => {
    focusOnOpenRef.current = true;
    onStateChange("pinned");
  }, [onStateChange]);

  const hideAssistant = useCallback(() => {
    setPendingOpen(false);
    onStateChange("hidden");
  }, [onStateChange]);

  const toggleAssistant = useCallback(() => {
    if (revealed) hideAssistant();
    else showAssistant();
  }, [hideAssistant, revealed, showAssistant]);

  useEscapeLayer(visible && focusWithin, "Assistant", () => {
    // CommandLayer handles Escape in window capture, before React's field
    // handler. Keep context control Escape inside the rail.
    if (contextControlsRef.current?.contains(document.activeElement)) {
      setContextPickerOpen(false);
      composerRef.current?.focus();
      return;
    }
    hideAssistant();
  });

  useEffect(() => {
    let raf = 0;
    let last = -1;
    const apply = () => {
      raf = 0;
      const next = window.innerWidth;
      if (next === last) return;
      last = next;
      setViewportWidth(next);
    };
    const updateViewportWidth = () => {
      if (!raf) raf = requestAnimationFrame(apply);
    };
    apply();
    window.addEventListener("resize", updateViewportWidth);
    return () => {
      window.removeEventListener("resize", updateViewportWidth);
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  useEffect(() => {
    const onToggleShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isAssistantToggleShortcut(event)) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault();
      toggleAssistant();
    };
    window.addEventListener("keydown", onToggleShortcut, true);
    return () => window.removeEventListener("keydown", onToggleShortcut, true);
  }, [toggleAssistant]);

  useEffect(() => {
    const previousState = previousStateRef.current;
    previousStateRef.current = state;

    if (previousState === "hidden" && visible) {
      if (focusOnOpenRef.current) {
        if (disabled) closeButtonRef.current?.focus();
        else composerRef.current?.focus({ preventScroll: true });
      }
      focusOnOpenRef.current = true;
    } else if (previousState !== "hidden" && !visible) {
      launcherRef.current?.focus();
    }
  }, [disabled, state, visible]);

  const handleRootPointerEnter = () => {
    pointerWithinRef.current = true;
  };
  const handleRootPointerLeave = () => {
    pointerWithinRef.current = false;
  };

  const resizeFromKeyboard = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = resolvedResizeStep * (event.shiftKey ? 4 : 1);
    let nextWidth: number | ((target: number) => number) | null = null;

    if (event.key === "ArrowLeft") nextWidth = (target) => target + step;
    if (event.key === "ArrowRight") nextWidth = (target) => target - step;
    if (event.key === "Home") nextWidth = resolvedMinWidth;
    if (event.key === "End") nextWidth = resolvedMaxWidth;
    if (nextWidth === null) return;

    event.preventDefault();
    resizeMotion.keyboard(nextWidth);
  };

  const chooseFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = event.currentTarget.files;
    if (files?.length) onFilesSelected(Array.from(files));
    event.currentTarget.value = "";
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    onSubmit({ text: composerValue, attachments });
  };

  const handleComposerKeyDown = (
    event: ReactKeyboardEvent<HTMLTextAreaElement>,
  ) => {
    if (
      !submitOnEnter ||
      event.key !== "Enter" ||
      event.shiftKey ||
      event.nativeEvent.isComposing ||
      !canSubmit
    ) {
      return;
    }

    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  };

  const handlePanelKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.key !== "Escape" || !revealed) return;
    event.preventDefault();
    event.stopPropagation();
    hideAssistant();
  };

  const handlePanelFocus = () => {
    setFocusWithin(true);
  };

  const handlePanelPointerDown = () => {};

  const handlePanelBlur = (event: ReactFocusEvent<HTMLElement>) => {
    const next = event.relatedTarget;
    if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
      setFocusWithin(false);
    }
  };

  return (
    <div
      className={classNames("applecms", styles.root, className)}
      data-assistant-sidebar=""
      data-layout={layout}
      data-state={state}
      style={rootStyle}
      onPointerEnter={handleRootPointerEnter}
      onPointerLeave={handleRootPointerLeave}
    >
      {state === "hidden" && (
        <ShortcutTooltip
          className={styles.launcherWrap}
          label={pendingCount > 0 ? `${pendingCount} assistant ${pendingCount === 1 ? "approval" : "approvals"} waiting` : launcherBusy ? "Assistant is working" : agent ? `Chat with ${agent.name}` : "Open assistant"}
          keys="⌘⇧A"
          placement="top"
        >
          <button
            ref={launcherRef}
            className={styles.launcher}
            type="button"
            aria-controls={panelId}
            aria-expanded="false"
            aria-keyshortcuts="Meta+Shift+A Control+Shift+A"
            aria-label={
              pendingCount > 0 ? `Open assistant, ${pendingCount} ${pendingCount === 1 ? "approval" : "approvals"} waiting` : launcherBusy ? "Open assistant (working)" : agent ? `Chat with ${agent.name}` : "Open assistant"
            }
            onClick={showAssistant}
          >
            {agent ? <span className={styles.launcherAvatar} style={{ backgroundColor: agent.color }}><CollaboratorMark provider={agent.provider} name={agent.name} /></span> : <SidebarIcon />}
            {launcherBusy && (
              <span className={styles.launcherBusy} aria-hidden="true" />
            )}
            {pendingCount > 0 ? (
              <span className={styles.launcherPending} aria-hidden="true">{pendingCount > 9 ? "9+" : pendingCount}</span>
            ) : null}
          </button>
        </ShortcutTooltip>
      )}

      <aside
        ref={panelRef}
        id={panelId}
        className={styles.panel}
        aria-hidden={!revealed}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabel ? undefined : titleId}
        inert={revealed ? undefined : true}
        onBlurCapture={handlePanelBlur}
        onFocusCapture={handlePanelFocus}
        onPointerDownCapture={handlePanelPointerDown}
        onKeyDown={handlePanelKeyDown}
      >
        <div
          className={styles.resizer}
          role="separator"
          tabIndex={visible ? 0 : -1}
          aria-label="Resize assistant sidebar"
          aria-orientation="vertical"
          aria-valuemax={resolvedMaxWidth}
          aria-valuemin={resolvedMinWidth}
          aria-valuenow={resolvedWidth}
          aria-valuetext={`${resolvedWidth} pixels wide`}
          title="Resize assistant sidebar"
          onKeyDown={resizeFromKeyboard}
          onPointerDown={resizeMotion.onPointerDown}
          onPointerMove={resizeMotion.onPointerMove}
          onPointerUp={resizeMotion.onPointerUp}
          onPointerCancel={resizeMotion.onPointerCancel}
          onLostPointerCapture={resizeMotion.onLostPointerCapture}

        />

        <header className={styles.header}>
          <div className={styles.titleRow}>
            {agent && <span className={styles.agentAvatar} style={{ backgroundColor: agent.color }}><CollaboratorMark provider={agent.provider} name={agent.name} /></span>}
            <div className={styles.titleAndSync}>
              <h2 id={titleId} className={styles.title}>
                {agent ? `Chat with ${agent.name}` : title}
              </h2>
              {/* Always present, so the line's height is reserved before the
                  first sync result and the rail does not shift on load. */}
              <AssistantHistorySync status={historySyncStatus} onRetry={onRetryHistorySync} />
            </div>
            {pendingCount > 0 && onOpenPendingConversation ? (
              <div className={styles.pendingMenu}>
                <button
                  type="button"
                  className={styles.pendingLabel}
                  aria-expanded={pendingOpen}
                  onClick={() => setPendingOpen((current) => !current)}
                >
                  {pendingCount} {pendingCount === 1 ? "approval" : "approvals"}
                </button>
                {pendingOpen ? (
                  <section className={styles.pendingPopover} aria-label="Waiting for approval">
                    <strong>Waiting for approval</strong>
                    <ul>
                      {pendingConversations.map((conversation) => (
                        <li key={conversation.id}>
                          <button type="button" onClick={() => {
                            setPendingOpen(false);
                            onOpenPendingConversation(conversation);
                          }}>
                            <span>{conversation.title}</span>
                            <small>{conversation.pendingProposalCount}</small>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}
              </div>
            ) : pendingCount > 0 ? (
              <span className={styles.pendingLabel}>{pendingCount} {pendingCount === 1 ? "approval" : "approvals"}</span>
            ) : null}
            <div className={styles.headerActions}>
              {nativeConnectionAvailable && connectionPreference && onChooseConnection ? (
                <select
                  className={styles.connectionSelect}
                  aria-label="Assistant connection"
                  title="Assistant connection"
                  value={connectionPreference}
                  disabled={submitting}
                  onChange={(event) => onChooseConnection(event.currentTarget.value as AssistantConnectionPreference)}
                >
                  <option value="native">ChatGPT</option>
                  <option value="api-key">Provider key</option>
                </select>
              ) : null}
              {onModelChange && modelChoices.length > 1 ? (
                <select
                  className={styles.modelSelect}
                  aria-label="Assistant model"
                  title="Assistant model"
                  value={selectedModel ?? modelChoices[0]?.id}
                  onChange={(event) => onModelChange(event.currentTarget.value)}
                >
                  {modelChoices.map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.label}
                    </option>
                  ))}
                </select>
              ) : null}
              {onNewConversation &&
              onOpenConversation &&
              onToggleConversationPinned &&
              conversations.length > 0 ? (
                <AssistantConversationHistory
                  activeConversationId={activeConversationId}
                  conversations={conversations}
                  onDeleteConversation={onDeleteConversation}
                  onNewConversation={onNewConversation}
                  onOpenConversation={onOpenConversation}
                  onSearchConversations={onSearchConversations}
                  onTogglePinned={onToggleConversationPinned}
                />
              ) : null}
              {/* A transcript is keyed to where you are, so without this the
                  only way to get a clean one was to navigate away and come
                  back. Hidden when there is nothing to clear, so it never
                  offers to do nothing. */}
              {onNewConversation && hasConversation ? (
                <button
                  className={styles.iconButton}
                  type="button"
                  aria-label="New chat"
                  title="New chat"
                  onClick={onNewConversation}
                >
                  <NewChatIcon />
                </button>
              ) : null}
              <button
                ref={closeButtonRef}
                className={styles.iconButton}
                type="button"
                aria-label="Hide assistant"
                aria-keyshortcuts="Meta+Shift+A Control+Shift+A"
                title="Hide assistant"
                onClick={hideAssistant}
              >
                <CloseIcon />
              </button>
            </div>
          </div>

        </header>

        <div
          className={styles.content}
          role="region"
          aria-label={contentLabel ?? `${title} conversation`}
        >
          {children}
        </div>

        <form
          className={styles.composer}
          aria-busy={submitting || undefined}
          aria-label={`${title} composer`}
          onSubmit={submit}
        >
          {!attachmentDisabled ? (
            <input
              ref={fileInputRef}
              id={fileInputId}
              type="file"
              accept={accept}
              aria-label="Choose assistant attachments"
              disabled={disabled || submitting}
              hidden
              multiple={multiple}
              onChange={chooseFiles}
            />
          ) : null}

          <div ref={contextControlsRef}>
          <AssistantContextPicker key={activeConversationId ?? contextKey ?? "context"}
            open={contextPickerOpen} onOpenChange={setContextPickerOpen}
            choice={onContextChoiceChange ? contextChoice : { ...contextChoice, itemIds: attachments.flatMap((a) => a.workspaceItemId ? [a.workspaceItemId] : []) }}
            onChange={onContextChoiceChange ?? ((choice) => {
              const added = availableContextItems.find((item) => choice.itemIds.includes(item.id) && !attachments.some((a) => a.workspaceItemId === item.id));
              if (added) onAddContextItem?.(added);
              attachments.filter((a) => a.workspaceItemId && !choice.itemIds.includes(a.workspaceItemId)).forEach(onRemoveAttachment);
            })}
            items={availableContextItems} hasItem={context?.kind === "item"}
            hasSelection={hasSelection} disabled={disabled || submitting}
            focusComposer={() => composerRef.current?.focus()} />
          </div>
          <AssistantAttachmentList attachments={attachments} disabled={disabled || submitting} onRemove={onRemoveAttachment} />

          <div className={styles.composerField}>
            {workspaceHandle ? (
              <WorkspaceAssistantSkillLauncher
                handle={workspaceHandle}
                composerRef={composerRef}
                value={composerValue}
                onChange={onComposerChange}
                disabled={disabled || submitting}
              />
            ) : null}
            {/* The chip lives with the input, where it answers the question
                the input raises: what will this message be about? Removable
                scope belongs here too when it arrives; the header stays a
                title bar. */}
            {context && (
              <div
                className={styles.contextChip}
                aria-label={
                  context.detail
                    ? `Context: ${context.label}, ${context.detail}`
                    : `Context: ${context.label}`
                }
                title={
                  context.detail
                    ? `${context.label} - ${context.detail}`
                    : context.label
                }
              >
                <span className={styles.contextIcon} aria-hidden="true">
                  {context.kind === "folder" ? (
                    <FolderIcon />
                  ) : context.kind === "workspace" ? (
                    <WorkspaceIcon />
                  ) : (
                    <DocumentIcon />
                  )}
                </span>
                <span className={styles.contextLabel}>{context.label}</span>
                {context.detail && (
                  <span className={styles.contextDetail}>{context.detail}</span>
                )}
              </div>
            )}
            <textarea
              ref={composerRef}
              className={styles.textarea}
              value={composerValue}
              rows={1}
              aria-label={composerLabel}
              aria-keyshortcuts={submitOnEnter ? "Enter" : undefined}
              disabled={disabled}
              enterKeyHint={submitOnEnter ? "send" : "enter"}
              maxLength={maxComposerLength}
              placeholder={resolvedComposerPlaceholder}
              onChange={(event) => onComposerChange(event.currentTarget.value)}
              onKeyDown={handleComposerKeyDown}
            />
            <div className={styles.composerToolbar}>
              {!attachmentDisabled ? (
                <button
                  className={styles.composerButton}
                  type="button"
                  disabled={disabled || submitting}
                  aria-controls={fileInputId}
                  aria-label="Add attachment"
                  title={attachmentTitle}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <PlusIcon />
                </button>
              ) : <span />}
              {submitting ? (
                <button
                  className={classNames(
                    styles.composerButton,
                    styles.submitButton,
                  )}
                  type="button"
                  aria-label="Stop assistant"
                  title="Stop assistant"
                  onClick={() => onCancel?.()}
                >
                  <StopIcon />
                </button>
              ) : (
                <button
                  className={classNames(
                    styles.composerButton,
                    styles.submitButton,
                  )}
                  type="submit"
                  disabled={!canSubmit}
                  aria-label="Send message"
                  title={
                    submitOnEnter ? "Send message (Return)" : "Send message"
                  }
                >
                  <SendIcon />
                </button>
              )}
            </div>
          </div>
        </form>
      </aside>
    </div>
  );
}

function SidebarIcon() {
  return (
    <svg viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <rect
        x="2.75"
        y="3.25"
        width="12.5"
        height="11.5"
        rx="1.5"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M11.25 3.75v10.5M8.75 6.75 10.9 9l-2.15 2.25"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.5"
      />
    </svg>
  );
}

/** A page with a pen: start again on what you are looking at. */
function NewChatIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <path
        d="M8.5 2H4a1.5 1.5 0 0 0-1.5 1.5v9A1.5 1.5 0 0 0 4 14h8a1.5 1.5 0 0 0 1.5-1.5V8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M11.3 2.2a1.1 1.1 0 0 1 1.6 1.6l-4 4-2.1.5.5-2.1z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}


function CloseIcon() {
  return (
    <svg viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path
        d="m5 5 8 8m0-8-8 8"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.65"
      />
    </svg>
  );
}


function FolderIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.25 4.25h4l1.15 1.4h6.35v7.1H2.25v-8.5Z"
        stroke="currentColor"
        strokeLinejoin="round"
        strokeWidth="1.3"
      />
      <path
        d="M2.5 6h11"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.3"
      />
    </svg>
  );
}

function WorkspaceIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect
        x="2.25"
        y="2.25"
        width="11.5"
        height="11.5"
        rx="1.5"
        stroke="currentColor"
        strokeWidth="1.3"
      />
      <path
        d="M6 2.75v10.5M6.5 6h6.75"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.3"
      />
    </svg>
  );
}


function PlusIcon() {
  return (
    <svg viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path
        d="M9 4.25v9.5M4.25 9h9.5"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.7"
      />
    </svg>
  );
}


function SendIcon() {
  return (
    <svg viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path
        d="M9 13.5v-9m-3.5 3.4L9 4.4l3.5 3.5"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.7"
      />
    </svg>
  );
}


export default AssistantSidebar;
