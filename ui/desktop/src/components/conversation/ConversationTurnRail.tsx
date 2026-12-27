import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Message } from '../../types/message';
import type { ScrollAreaHandle } from '../ui/scroll-area';
import { cn } from '../../utils';
import { extractConversationTurns, type ConversationTurn } from './conversationTurns';

interface ConversationTurnRailProps {
  messages: readonly Message[];
  sessionId: string;
  scrollRef: React.RefObject<ScrollAreaHandle | null>;
  conversationRef: React.RefObject<HTMLDivElement | null>;
  onRevealHiddenMessages?: () => void;
  revealedHiddenMessages?: boolean;
  className?: string;
}

const MIN_TURNS_TO_SHOW = 2;
const VIEWPORT_EDGE_MARGIN_PX = 8;
const SCROLL_TARGET_OFFSET_PX = 16;
const PREVIEW_EDGE_CLAMP_PX = 56;

function escapeAttrSelector(value: string): string {
  if (typeof globalThis.CSS !== 'undefined' && typeof globalThis.CSS.escape === 'function') {
    return globalThis.CSS.escape(value);
  }
  return value.replace(/["\\]/g, '\\$&');
}

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

function getTickPaddingClass(turnCount: number): string {
  if (turnCount <= 24) return 'py-[3px]';
  if (turnCount <= 60) return 'py-[2px]';
  return 'py-[1.5px]';
}

export const ConversationTurnRail: React.FC<ConversationTurnRailProps> = ({
  messages,
  sessionId,
  scrollRef,
  conversationRef,
  onRevealHiddenMessages,
  revealedHiddenMessages = false,
  className,
}) => {
  const turns = useMemo(() => extractConversationTurns(messages), [messages]);
  const [visibleTurnIds, setVisibleTurnIds] = useState<Set<string>>(() => new Set());
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [previewTopPx, setPreviewTopPx] = useState<number | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const rafRef = useRef<number | null>(null);
  const pendingScrollTurnIdRef = useRef<string | null>(null);

  const shouldRender = turns.length >= MIN_TURNS_TO_SHOW;

  useEffect(() => {
    setActiveIndex(null);
    setPreviewTopPx(null);
    pendingScrollTurnIdRef.current = null;
  }, [sessionId]);

  const computeVisibleTurns = useCallback(() => {
    const viewport = scrollRef.current?.viewportRef.current;
    const conversationEl = conversationRef.current;
    if (!viewport || !conversationEl) {
      return;
    }

    const vpRect = viewport.getBoundingClientRect();
    if (vpRect.height <= 0) {
      return;
    }

    const spans = new Map<string, { minTop: number; maxBottom: number }>();
    const nodes = conversationEl.querySelectorAll<HTMLElement>('[data-turn-id]');

    nodes.forEach((node) => {
      const turnId = node.dataset.turnId;
      if (!turnId) return;
      const rect = node.getBoundingClientRect();
      if (rect.height === 0 && rect.width === 0) return;
      const existing = spans.get(turnId);
      if (existing) {
        existing.minTop = Math.min(existing.minTop, rect.top);
        existing.maxBottom = Math.max(existing.maxBottom, rect.bottom);
      } else {
        spans.set(turnId, { minTop: rect.top, maxBottom: rect.bottom });
      }
    });

    const nextVisible = new Set<string>();
    const topBound = vpRect.top + VIEWPORT_EDGE_MARGIN_PX;
    const bottomBound = vpRect.bottom - VIEWPORT_EDGE_MARGIN_PX;

    spans.forEach((span, turnId) => {
      if (span.maxBottom > topBound && span.minTop < bottomBound) {
        nextVisible.add(turnId);
      }
    });

    setVisibleTurnIds((prev) => (setsEqual(prev, nextVisible) ? prev : nextVisible));
  }, [conversationRef, scrollRef]);

  const scheduleVisibilityUpdate = useCallback(() => {
    if (rafRef.current !== null) {
      return;
    }
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      computeVisibleTurns();
    });
  }, [computeVisibleTurns]);

  useEffect(() => {
    if (!shouldRender) {
      return undefined;
    }

    const viewport = scrollRef.current?.viewportRef.current;
    const conversationEl = conversationRef.current;
    computeVisibleTurns();

    if (!viewport) {
      return undefined;
    }

    viewport.addEventListener('scroll', scheduleVisibilityUpdate, { passive: true });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(scheduleVisibilityUpdate);
      resizeObserver.observe(viewport);
      if (conversationEl) {
        resizeObserver.observe(conversationEl);
      }
    }

    return () => {
      viewport.removeEventListener('scroll', scheduleVisibilityUpdate);
      resizeObserver?.disconnect();
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [
    shouldRender,
    sessionId,
    turns.length,
    scrollRef,
    conversationRef,
    computeVisibleTurns,
    scheduleVisibilityUpdate,
  ]);

  const scrollToTurnInDom = useCallback(
    (turnId: string): boolean => {
      const viewport = scrollRef.current?.viewportRef.current;
      const conversationEl = conversationRef.current;
      if (!viewport || !conversationEl) {
        return false;
      }

      const target = conversationEl.querySelector<HTMLElement>(
        `[data-turn-id="${escapeAttrSelector(turnId)}"]`
      );
      if (!target) {
        return false;
      }

      const vpRect = viewport.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const targetTop = Math.max(
        0,
        viewport.scrollTop + (targetRect.top - vpRect.top) - SCROLL_TARGET_OFFSET_PX
      );

      scrollRef.current?.scrollToPosition({ top: targetTop, behavior: 'smooth' });
      return true;
    },
    [conversationRef, scrollRef]
  );

  useEffect(() => {
    const pendingTurnId = pendingScrollTurnIdRef.current;
    if (!pendingTurnId || !revealedHiddenMessages) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      if (scrollToTurnInDom(pendingTurnId)) {
        pendingScrollTurnIdRef.current = null;
      }
    });

    return () => window.cancelAnimationFrame(frame);
  }, [revealedHiddenMessages, messages.length, scrollToTurnInDom]);

  const handleSelectTurn = useCallback(
    (turn: ConversationTurn) => {
      if (scrollToTurnInDom(turn.id)) {
        pendingScrollTurnIdRef.current = null;
        return;
      }

      if (onRevealHiddenMessages) {
        pendingScrollTurnIdRef.current = turn.id;
        onRevealHiddenMessages();
      }
    },
    [onRevealHiddenMessages, scrollToTurnInDom]
  );

  const updatePreviewAnchor = useCallback((index: number, button: HTMLButtonElement | null) => {
    setActiveIndex(index);
    const container = containerRef.current;
    if (!container || !button) {
      setPreviewTopPx(null);
      return;
    }

    const containerRect = container.getBoundingClientRect();
    const buttonRect = button.getBoundingClientRect();
    const rawCenter = buttonRect.top + buttonRect.height / 2 - containerRect.top;
    const clamped =
      containerRect.height > PREVIEW_EDGE_CLAMP_PX * 2
        ? Math.min(
            Math.max(rawCenter, PREVIEW_EDGE_CLAMP_PX),
            containerRect.height - PREVIEW_EDGE_CLAMP_PX
          )
        : rawCenter;

    setPreviewTopPx(clamped);
  }, []);

  const handleRailKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLElement>, index: number) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        const nextIndex = Math.min(turns.length - 1, index + 1);
        buttonRefs.current[nextIndex]?.focus();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        const prevIndex = Math.max(0, index - 1);
        buttonRefs.current[prevIndex]?.focus();
      } else if (event.key === 'Home') {
        event.preventDefault();
        buttonRefs.current[0]?.focus();
      } else if (event.key === 'End') {
        event.preventDefault();
        buttonRefs.current[turns.length - 1]?.focus();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        setActiveIndex(null);
        setPreviewTopPx(null);
      }
    },
    [turns.length]
  );

  if (!shouldRender) {
    return null;
  }

  const activeTurn = activeIndex !== null ? (turns[activeIndex] ?? null) : null;
  const tickPaddingClass = getTickPaddingClass(turns.length);

  return (
    <div
      ref={containerRef}
      className={cn(
        'pointer-events-none absolute inset-y-8 left-2 z-20 flex items-center',
        className
      )}
      data-testid="conversation-turn-rail"
    >
      <nav
        aria-label="Conversation turns"
        className="pointer-events-auto relative flex max-h-full flex-col items-start overflow-y-auto py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        onMouseLeave={() => {
          setActiveIndex(null);
          setPreviewTopPx(null);
        }}
      >
        {turns.map((turn, index) => {
          const isVisible = visibleTurnIds.has(turn.id);
          const isActive = activeIndex === index;

          return (
            <button
              key={turn.id}
              ref={(el) => {
                buttonRefs.current[index] = el;
              }}
              type="button"
              aria-label={`Jump to turn ${index + 1}: ${turn.promptPreview}`}
              aria-current={isVisible ? 'true' : undefined}
              data-testid="conversation-turn-tick"
              data-turn-visible={isVisible ? 'true' : 'false'}
              data-turn-active={isActive ? 'true' : 'false'}
              onMouseEnter={(event) => updatePreviewAnchor(index, event.currentTarget)}
              onFocus={(event) => updatePreviewAnchor(index, event.currentTarget)}
              onBlur={(event) => {
                const nextFocused = event.relatedTarget as Node | null;
                if (!nextFocused || !event.currentTarget.parentElement?.contains(nextFocused)) {
                  setActiveIndex(null);
                  setPreviewTopPx(null);
                }
              }}
              onKeyDown={(event) => handleRailKeyDown(event, index)}
              onClick={() => handleSelectTurn(turn)}
              className={cn(
                'group flex w-5 cursor-pointer items-center focus:outline-none',
                tickPaddingClass
              )}
            >
              <span
                className={cn(
                  'block rounded-full transition-all duration-150',
                  isActive
                    ? 'h-[2px] w-4 bg-text-primary'
                    : isVisible
                      ? 'h-[2px] w-2.5 bg-text-primary/85'
                      : 'h-[1.5px] w-2 bg-text-tertiary/35 group-hover:w-3.5 group-hover:bg-text-secondary'
                )}
              />
            </button>
          );
        })}
      </nav>

      {activeTurn && (
        <div
          role="tooltip"
          data-testid="conversation-turn-preview"
          style={previewTopPx !== null ? { top: `${previewTopPx}px` } : undefined}
          className={cn(
            'pointer-events-none absolute left-full ml-2 w-72 max-w-[min(288px,calc(100vw-96px))] -translate-y-1/2 rounded-xl border border-border-primary bg-background-primary/95 px-3.5 py-2.5 shadow-lg backdrop-blur-md',
            previewTopPx === null && 'top-1/2'
          )}
        >
          <p className="truncate text-[13px] font-medium text-text-primary">
            {activeTurn.promptPreview}
          </p>
          {activeTurn.responsePreview && (
            <p className="mt-1 line-clamp-3 text-xs leading-relaxed text-text-secondary">
              {activeTurn.responsePreview}
            </p>
          )}
        </div>
      )}
    </div>
  );
};
