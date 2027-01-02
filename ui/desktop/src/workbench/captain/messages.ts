import { defineMessages } from '../../i18n';

export const captainMessages = defineMessages({
  newCaptain: { id: 'captain.new', defaultMessage: 'New captain' },
  kind: { id: 'captain.kind', defaultMessage: 'Kind of chat' },
  kindChat: { id: 'captain.kindChat', defaultMessage: 'Chat' },
  kindCaptain: { id: 'captain.kindCaptain', defaultMessage: 'Captain' },
  introduction: {
    id: 'captain.introduction',
    defaultMessage:
      'A captain starts other chats in this job and brings you their results and questions. It does not open or change files itself.',
  },
  service: { id: 'captain.service', defaultMessage: 'AI service that leads' },
  noService: {
    id: 'captain.noService',
    defaultMessage:
      'None of your AI services can lead other chats. Connect an API key, a local model, Claude Code, Codex, Copilot or Mistral Vibe.',
  },
  needsYou: { id: 'captain.needsYou', defaultMessage: 'Needs you' },
  openChat: { id: 'captain.openChat', defaultMessage: 'Open chat' },
  nextQuestion: {
    id: 'captain.nextQuestion',
    defaultMessage: 'Next ({position} of {total})',
  },
  chatsWorking: {
    id: 'captain.chatsWorking',
    defaultMessage: '{count, plural, one {# chat working} other {# chats working}}',
  },
  stopAll: { id: 'captain.stopAll', defaultMessage: 'Stop all' },
  stopFailed: { id: 'captain.stopFailed', defaultMessage: "Couldn't stop the captain" },
  queued: { id: 'captain.status.queued', defaultMessage: 'Queued' },
  running: { id: 'captain.status.running', defaultMessage: 'Working' },
  finished: { id: 'captain.status.finished', defaultMessage: 'Finished' },
  failed: { id: 'captain.status.failed', defaultMessage: 'Failed' },
  stopped: { id: 'captain.status.stopped', defaultMessage: 'Stopped' },
  interrupted: { id: 'captain.status.interrupted', defaultMessage: 'Interrupted' },
  settingTitle: { id: 'captain.setting.title', defaultMessage: 'Captains (beta)' },
  settingDescription: {
    id: 'captain.setting.description',
    defaultMessage:
      'Start a chat that leads others: it hands out the work and brings you their results and questions',
  },
  settingFailed: {
    id: 'captain.setting.failed',
    defaultMessage: "Couldn't change the Captains setting",
  },
});
