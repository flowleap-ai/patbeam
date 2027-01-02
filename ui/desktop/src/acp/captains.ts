import { useSyncExternalStore } from 'react';
import type { CaptainUpdate } from '@aaif/goose-acp-client';

export type Captains = ReadonlyMap<string, CaptainUpdate>;

let captains: Captains = new Map();
const listeners = new Set<() => void>();

export function setCaptain(captainId: string, captain: CaptainUpdate): void {
  captains = new Map(captains).set(captainId, captain);
  for (const listener of listeners) {
    listener();
  }
}

/**
 * Session info may have been on its way while a newer notification arrived, so it only
 * fills in captains that no notification has told of.
 */
export function setCaptainFromSessionInfo(captainId: string, captain: CaptainUpdate): void {
  if (!captains.has(captainId)) {
    setCaptain(captainId, captain);
  }
}

/** Whether the captain asked the user something and had no message from them since. */
export function waitsForUser(captain: CaptainUpdate | undefined): boolean {
  return captain?.status?.progress === 'waiting_for_user';
}

/** The server that ran the chats has stopped. A new one marks them the same way when it starts. */
export function interruptCaptains(): void {
  for (const [captainId, captain] of captains) {
    if (captain.chats.some(isWorking)) {
      setCaptain(captainId, {
        ...captain,
        chats: captain.chats.map((chat) =>
          isWorking(chat) ? { ...chat, status: 'interrupted' } : chat
        ),
      });
    }
  }
}

export function getCaptains(): Captains {
  return captains;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useCaptains(): Captains {
  return useSyncExternalStore(subscribe, getCaptains);
}

export function captainOf(all: Captains, sessionId: string): string | undefined {
  for (const [captainId, captain] of all) {
    if (captain.chats.some((chat) => chat.sessionId === sessionId)) {
      return captainId;
    }
  }
  return undefined;
}

export function isWorking(chat: CaptainUpdate['chats'][number]): boolean {
  return chat.status === 'queued' || chat.status === 'running';
}
