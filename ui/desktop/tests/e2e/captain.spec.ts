import { execFileSync } from 'child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { Page } from '@playwright/test';
import { test as base, expect, runApp } from './fixtures';
import { ScriptedAi, textOf, type AiReply, type AiRequest } from './scriptedAi';

const GOAL = 'Prepare the response to the office action';
const SEARCH = 'Compare claim 1 with D1';
const AMEND = 'Amend claim 1 in claims.md';
const WAIT = 'Check the formal requirements';
const SOURCE = 'patbeam://open?doc=D1.md&quote=a%20spring-loaded%20valve';
const AMENDED = '1. A pump with a spring-loaded valve made of ceramic.\n';

function captainReply({ messages }: AiRequest): AiReply {
  const last = messages[messages.length - 1];
  const text = textOf(last.content);
  if (last.role === 'tool') {
    if (!text.includes('Started chat')) {
      return 'Done.';
    }
    return messages.some(({ content }) => textOf(content).includes('formal requirements'))
      ? 'I started a chat that checks the formal requirements.'
      : 'I started two chats: one compares claim 1 with D1, the other amends the claim.';
  }
  if (text.includes('This is an automatic message')) {
    const amended = text.includes('names the ceramic valve');
    const found = text.includes('spring-loaded valve');
    return [
      {
        tool: 'message_user',
        arguments: {
          message: [
            found && `D1 shows the valve of claim 1 ([D1](${SOURCE})).`,
            amended && 'Claim 1 now names the ceramic valve. Please check it before filing.',
          ]
            .filter(Boolean)
            .join(' '),
        },
      },
      {
        tool: 'set_status',
        arguments: amended
          ? { progress: 'waiting_for_user', summary: 'The response is ready for your check' }
          : { progress: 'working', summary: 'Claim 1 is being amended' },
      },
    ];
  }
  if (text.includes('formal requirements')) {
    return [{ tool: 'start_chat', arguments: { title: 'Formal check', task: WAIT } }];
  }
  return [
    { tool: 'start_chat', arguments: { title: 'Compare with D1', task: SEARCH } },
    {
      tool: 'start_chat',
      arguments: { title: 'Amend claim 1', task: AMEND, documents: ['claims.md'] },
    },
  ];
}

const test = base.extend<{ matterFolder: string }>({
  matterFolder: async ({ browserName }, provide) => {
    void browserName;
    const root = await mkdtemp(join(tmpdir(), 'patbeam-captain-'));
    const folder = join(root, 'Pump matter');
    await mkdir(folder);
    await writeFile(join(folder, 'claims.md'), '1. A pump with a valve.\n');
    await writeFile(join(folder, 'D1.md'), 'The pump has a spring-loaded valve.\n');
    await provide(folder);
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  },

  appLaunch: async ({ matterFolder }, provide) => {
    const ai = await ScriptedAi.start(
      [
        { opening: GOAL, reply: captainReply },
        {
          opening: SEARCH,
          reply: () => `D1 shows a spring-loaded valve ([D1](${SOURCE})).`,
        },
        {
          opening: AMEND,
          reply: ({ messages }) => {
            const last = messages[messages.length - 1];
            // An approval does not outlive the engine, so the AI has to ask again.
            return last.role === 'tool' && !textOf(last.content).includes('approval expired')
              ? 'Claim 1 in claims.md now names the ceramic valve.'
              : [
                  {
                    tool: 'write',
                    arguments: { path: join(matterFolder, 'claims.md'), content: AMENDED },
                  },
                ];
          },
        },
        { opening: WAIT, reply: () => new Promise(() => undefined) },
      ],
      'Office action response'
    );
    const root = join(matterFolder, '..');
    const userData = join(root, 'app');
    await mkdir(join(root, 'goose', 'config'), { recursive: true });
    await mkdir(userData);
    await writeFile(
      join(root, 'goose', 'config', 'config.yaml'),
      [
        'GOOSE_PROVIDER: openai',
        'GOOSE_MODEL: gpt-4o-mini',
        'GOOSE_MODE: approve',
        'GOOSE_TELEMETRY_ENABLED: false',
        'extensions:',
        '  developer:',
        '    type: platform',
        '    name: developer',
        '    description: Files and commands',
        '    enabled: true',
        '',
      ].join('\n')
    );
    await provide({
      env: {
        GOOSE_PATH_ROOT: join(root, 'goose'),
        GOOSE_DISABLE_KEYRING: '1',
        OPENAI_HOST: ai.url,
        OPENAI_API_KEY: 'scripted',
      },
      args: [
        `--user-data-dir=${userData}`,
        ...(process.env.CAPTAIN_SCREENSHOTS ? ['--force-device-scale-factor=2'] : []),
      ],
    });
    await ai.stop();
  },
});

async function screenshot(page: Page, name: string) {
  const folder = process.env.CAPTAIN_SCREENSHOTS;
  if (folder) {
    await page.screenshot({ path: join(folder, `${name}.png`), animations: 'disabled' });
  }
}

async function startCaptain(page: Page, matterFolder: string) {
  await page.evaluate((folder) => window.electron.matter.initMatter(folder), matterFolder);
  await page.evaluate(() => {
    window.location.hash = '#/settings?section=app';
  });
  await page.reload();
  await page.getByTestId('captains-setting').click();
  await expect(page.getByTestId('captains-setting')).toBeChecked();
  await screenshot(page, 'setting');
  await page.evaluate(() => {
    window.location.hash = '#/';
  });

  await page.getByTestId('job-new-captain-button').click();
  await expect(page.getByLabel('AI service that leads')).toHaveValue('openai');
  await screenshot(page, 'new-captain');
  const composer = page.locator('[data-testid="chat-input"]:visible');
  await composer.fill(`${GOAL}. Claim 1 must name the ceramic valve.`);
  await composer.press('Enter');
}

const sidebarChat = (page: Page, title: string) =>
  page.locator('[data-testid^="sidebar-chat-"]').filter({ hasText: title });

test('a captain prepares the response to an office action', async ({ goosePage, matterFolder }) => {
  test.setTimeout(120_000);
  const page = goosePage;
  await startCaptain(page, matterFolder);
  const composer = page.locator('[data-testid="chat-input"]:visible');

  const panel = page.getByRole('region', { name: 'Agent' });
  const chat = (title: string) => sidebarChat(page, title);
  await expect(panel.getByText('I started two chats')).toBeVisible();

  const needsYou = page.getByTestId('captain-needs-you');
  await expect(needsYou).toContainText('Amend claim 1');
  await expect(chat('Compare with D1')).toContainText('Finished');
  await expect(chat('Amend claim 1')).toContainText('Needs you');
  await expect(panel.getByText('D1 shows the valve of claim 1')).toBeInViewport();
  await screenshot(page, 'needs-you');
  expect(await readFile(join(matterFolder, 'claims.md'), 'utf8')).not.toBe(AMENDED);

  // Opening the chat makes the server ask again. The answer from the captain must still count.
  await needsYou.getByRole('button', { name: 'Open chat' }).click();
  await expect(page.locator('button:visible', { hasText: 'Allow Once' })).toHaveCount(1);
  await expect(panel.getByText(AMEND)).toHaveCount(1);
  await screenshot(page, 'its-chat');
  await chat('Office action response').click();
  await needsYou.getByRole('button', { name: 'Allow Once' }).click();

  await expect(panel.getByText('Claim 1 now names the ceramic valve.')).toBeVisible();
  await expect(needsYou).toHaveCount(0);
  await expect(page.getByTestId('captain-bar')).toContainText('ready for your check');
  await expect(chat('Amend claim 1')).toContainText('Finished');
  expect(await readFile(join(matterFolder, 'claims.md'), 'utf8')).toBe(AMENDED);
  await expect(page.getByTestId('captain-bar')).toContainText('Needs you');
  await expect(chat('Office action response')).toContainText('Needs you');
  await screenshot(page, 'done');

  await composer.fill('Now check the formal requirements');
  await composer.press('Enter');
  await expect(chat('Formal check')).toContainText('Working');
  await expect(panel.getByText('I started a chat that checks')).toBeVisible();
  await expect(page.getByTestId('captain-bar')).not.toContainText('Needs you');
  await expect(chat('Office action response')).not.toContainText('Needs you');
  await screenshot(page, 'working');
  await page.getByTestId('captain-stop-all').click();
  await expect(chat('Formal check')).toContainText('Stopped');
  await expect(page.getByTestId('captain-stop-all')).toHaveCount(0);
});

test('a captain goes on after its engine stopped', async ({
  appLaunch,
  matterFolder,
}, testInfo) => {
  test.skip(process.platform === 'win32', 'Stops the engine with pkill');
  test.setTimeout(240_000);

  await runApp(appLaunch, testInfo, async (page) => {
    await startCaptain(page, matterFolder);
    const needsYou = page.getByTestId('captain-needs-you');
    await expect(needsYou).toContainText('Amend claim 1');
    await expect(sidebarChat(page, 'Compare with D1')).toContainText('Finished');

    const { acpUrl } = (await page.evaluate(() => window.electron.getAcpConnectionInfo()))!;
    execFileSync('pkill', ['-KILL', '-f', `serve .*--port ${new URL(acpUrl).port}`]);
    await expect(sidebarChat(page, 'Amend claim 1')).toContainText('Interrupted');
    await expect(needsYou).toHaveCount(0);
    await expect(page.getByTestId('captain-stop-all')).toHaveCount(0);
    await screenshot(page, 'engine-stopped');
  });

  await runApp(appLaunch, testInfo, async (page) => {
    const panel = page.getByRole('region', { name: 'Agent' });
    await sidebarChat(page, 'Office action response').click();
    const needsYou = page.getByTestId('captain-needs-you');
    await expect(needsYou).toContainText('Amend claim 1');
    await needsYou.getByRole('button', { name: 'Allow Once' }).click();
    await expect(needsYou).toHaveCount(0);
    await needsYou.getByRole('button', { name: 'Allow Once' }).click();
    await expect(sidebarChat(page, 'Amend claim 1')).toContainText('Finished');
    await expect(panel.getByText('Claim 1 now names the ceramic valve.')).toBeVisible();

    await sidebarChat(page, 'Amend claim 1').click();
    await expect(panel.getByText('Claim 1 in claims.md now names')).toBeVisible();
    await screenshot(page, 'after-restart');
    await expect(panel.getByText(AMEND)).toHaveCount(1);
  });
  expect(await readFile(join(matterFolder, 'claims.md'), 'utf8')).toBe(AMENDED);
});
