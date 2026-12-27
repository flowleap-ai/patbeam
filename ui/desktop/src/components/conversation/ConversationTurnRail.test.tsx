import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Message } from '../../types/message';
import type { ScrollAreaHandle } from '../ui/scroll-area';
import { ConversationTurnRail } from './ConversationTurnRail';

const visibleMeta: Message['metadata'] = { agentVisible: true, userVisible: true };

function makeTurnMessages(count: number): Message[] {
  const result: Message[] = [];
  for (let i = 1; i <= count; i++) {
    result.push({
      id: `user-${i}`,
      role: 'user',
      created: i * 10,
      content: [{ type: 'text', text: `Prompt number ${i}` }],
      metadata: visibleMeta,
    });
    result.push({
      id: `assistant-${i}`,
      role: 'assistant',
      created: i * 10 + 1,
      content: [{ type: 'text', text: `Response details for turn ${i}` }],
      metadata: visibleMeta,
    });
  }
  return result;
}

function mockRect(top: number, height: number): ReturnType<HTMLElement['getBoundingClientRect']> {
  return {
    top,
    bottom: top + height,
    left: 0,
    right: 400,
    width: 400,
    height,
    x: 0,
    y: top,
    toJSON: () => ({}),
  };
}

describe('ConversationTurnRail', () => {
  it('does not render for fewer than two turns', () => {
    const scrollRef = React.createRef<ScrollAreaHandle>();
    const conversationRef = React.createRef<HTMLDivElement>();

    render(
      <ConversationTurnRail
        messages={makeTurnMessages(1)}
        sessionId="s1"
        scrollRef={scrollRef}
        conversationRef={conversationRef}
      />
    );

    expect(screen.queryByTestId('conversation-turn-rail')).not.toBeInTheDocument();
  });

  it('renders ticks, shows hover preview, highlights visible turns, and scrolls on click', () => {
    const messages = makeTurnMessages(3);
    const scrollToPosition = vi.fn();

    const viewport = document.createElement('div');
    viewport.scrollTop = 100;
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(mockRect(0, 400));

    const conversation = document.createElement('div');
    const rowTops = [-300, 50, 260];
    rowTops.forEach((top, idx) => {
      const el = document.createElement('div');
      el.dataset.turnId = `user-${idx + 1}`;
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(mockRect(top, 180));
      conversation.appendChild(el);
    });

    const scrollRef: React.RefObject<ScrollAreaHandle | null> = {
      current: {
        scrollToBottom: vi.fn(),
        scrollToPosition,
        isAtBottom: () => false,
        isFollowing: false,
        viewportRef: { current: viewport },
      },
    };
    const conversationRef: React.RefObject<HTMLDivElement | null> = {
      current: conversation,
    };

    render(
      <ConversationTurnRail
        messages={messages}
        sessionId="s1"
        scrollRef={scrollRef}
        conversationRef={conversationRef}
      />
    );

    const ticks = screen.getAllByTestId('conversation-turn-tick');
    expect(ticks).toHaveLength(3);

    // Turn 1 is scrolled out above (-300..-120), turns 2 & 3 intersect viewport (0..400).
    expect(ticks[0]).toHaveAttribute('data-turn-visible', 'false');
    expect(ticks[1]).toHaveAttribute('data-turn-visible', 'true');
    expect(ticks[2]).toHaveAttribute('data-turn-visible', 'true');

    // Hovering tick 1 opens preview popover with prompt + assistant snippet.
    fireEvent.mouseEnter(ticks[0]);
    const preview = screen.getByTestId('conversation-turn-preview');
    expect(preview).toHaveTextContent('Prompt number 1');
    expect(preview).toHaveTextContent('Response details for turn 1');

    // Clicking tick 2 scrolls to its position (scrollTop 100 + rect.top 50 - offset 16 = 134).
    fireEvent.click(ticks[1]);
    expect(scrollToPosition).toHaveBeenCalledWith({ top: 134, behavior: 'smooth' });

    // Leaving the rail dismisses the preview.
    fireEvent.mouseLeave(screen.getByRole('navigation', { name: 'Conversation turns' }));
    expect(screen.queryByTestId('conversation-turn-preview')).not.toBeInTheDocument();
  });

  it('reveals hidden messages when jumping to a turn not yet in the DOM', () => {
    const messages = makeTurnMessages(2);
    const scrollToPosition = vi.fn();
    const onRevealHiddenMessages = vi.fn();

    const viewport = document.createElement('div');
    viewport.scrollTop = 0;
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(mockRect(0, 400));

    const conversation = document.createElement('div');
    const scrollRef: React.RefObject<ScrollAreaHandle | null> = {
      current: {
        scrollToBottom: vi.fn(),
        scrollToPosition,
        isAtBottom: () => false,
        isFollowing: false,
        viewportRef: { current: viewport },
      },
    };
    const conversationRef: React.RefObject<HTMLDivElement | null> = {
      current: conversation,
    };

    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 1;
    });

    const { rerender } = render(
      <ConversationTurnRail
        messages={messages}
        sessionId="s1"
        scrollRef={scrollRef}
        conversationRef={conversationRef}
        onRevealHiddenMessages={onRevealHiddenMessages}
        revealedHiddenMessages={false}
      />
    );

    const ticks = screen.getAllByTestId('conversation-turn-tick');
    fireEvent.click(ticks[1]);

    expect(onRevealHiddenMessages).toHaveBeenCalledTimes(1);
    expect(scrollToPosition).not.toHaveBeenCalled();

    // Once MessageList reveals the hidden turn in the DOM, the pending scroll completes.
    const revealedEl = document.createElement('div');
    revealedEl.dataset.turnId = 'user-2';
    vi.spyOn(revealedEl, 'getBoundingClientRect').mockReturnValue(mockRect(220, 100));
    conversation.appendChild(revealedEl);

    act(() => {
      rerender(
        <ConversationTurnRail
          messages={messages}
          sessionId="s1"
          scrollRef={scrollRef}
          conversationRef={conversationRef}
          onRevealHiddenMessages={onRevealHiddenMessages}
          revealedHiddenMessages={true}
        />
      );
    });

    expect(scrollToPosition).toHaveBeenCalledWith({ top: 204, behavior: 'smooth' });
    rafSpy.mockRestore();
  });

  it('supports keyboard navigation between ticks', () => {
    const messages = makeTurnMessages(3);
    const scrollRef = React.createRef<ScrollAreaHandle>();
    const conversationRef = React.createRef<HTMLDivElement>();

    render(
      <ConversationTurnRail
        messages={messages}
        sessionId="s1"
        scrollRef={scrollRef}
        conversationRef={conversationRef}
      />
    );

    const ticks = screen.getAllByTestId('conversation-turn-tick');
    act(() => {
      ticks[0].focus();
    });
    expect(screen.getByTestId('conversation-turn-preview')).toHaveTextContent('Prompt number 1');

    fireEvent.keyDown(ticks[0], { key: 'ArrowDown' });
    expect(document.activeElement).toBe(ticks[1]);
    expect(screen.getByTestId('conversation-turn-preview')).toHaveTextContent('Prompt number 2');

    fireEvent.keyDown(ticks[1], { key: 'End' });
    expect(document.activeElement).toBe(ticks[2]);
    expect(screen.getByTestId('conversation-turn-preview')).toHaveTextContent('Prompt number 3');

    fireEvent.keyDown(ticks[2], { key: 'Escape' });
    expect(screen.queryByTestId('conversation-turn-preview')).not.toBeInTheDocument();
  });
});
