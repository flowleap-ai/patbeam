import { useSyncExternalStore } from 'react';
import type { ActionRequired } from '../types/message';

/** An approval or a question that the server waits for, in any chat, open or not. */
export interface OpenQuestion {
  sessionId: string;
  content: ActionRequired & { type: 'actionRequired' };
}

let questions: ReadonlyMap<string, OpenQuestion> = new Map();
const listeners = new Set<() => void>();

function update(next: ReadonlyMap<string, OpenQuestion>): void {
  questions = next;
  for (const listener of listeners) {
    listener();
  }
}

export function addOpenQuestion(key: string, question: OpenQuestion): void {
  update(new Map(questions).set(key, question));
}

export function removeOpenQuestion(key: string): void {
  if (questions.has(key)) {
    const next = new Map(questions);
    next.delete(key);
    update(next);
  }
}

export function getOpenQuestions(): ReadonlyMap<string, OpenQuestion> {
  return questions;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useOpenQuestions(): ReadonlyMap<string, OpenQuestion> {
  return useSyncExternalStore(subscribe, getOpenQuestions);
}
