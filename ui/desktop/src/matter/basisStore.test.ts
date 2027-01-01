import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BasisStore } from './basisStore';

const KEY = 'a'.repeat(32);
const sha = (text: string) => crypto.createHash('sha256').update(text).digest('hex');

describe('BasisStore', () => {
  let folder: string;
  let store: BasisStore;

  beforeEach(async () => {
    folder = await fs.mkdtemp(path.join(os.tmpdir(), 'patbeam-basis-'));
    await fs.writeFile(path.join(folder, 'Application.pdf'), 'as filed');
    store = new BasisStore(folder);
  });
  afterEach(() => fs.rm(folder, { recursive: true, force: true }));

  it('keeps the mark with the SHA-256 of the file at that time', async () => {
    expect(await store.read()).toEqual({ source: null, choices: [], answers: [] });
    await store.markSource('Application.pdf');
    await fs.writeFile(path.join(folder, 'Application.pdf'), 'changed');
    const { source } = await new BasisStore(folder).read();
    expect(source).toMatchObject({ document: 'Application.pdf', sha256: sha('as filed') });
    expect((await store.markSource('Application.pdf')).source?.sha256).toBe(sha('changed'));
    expect((await store.clearSource()).source).toBeNull();
    expect(await fs.readFile(path.join(folder, 'Application.pdf'), 'utf8')).toBe('changed');
  });

  it('keeps one choice for each addition of each document', async () => {
    const choice = {
      document: 'Claims.docx',
      key: KEY,
      paragraphKey: 'b'.repeat(32),
      sha256: sha('x'),
      sheet: 8,
      quote: 'pad 14',
    };
    await store.saveChoice(choice);
    await store.saveChoice({ ...choice, quote: 'an adhesive layer' });
    expect((await store.read()).choices[0].paragraphKey).toBe(choice.paragraphKey);
    const both = await store.saveChoice({ ...choice, document: 'Other.docx' });
    expect(both.choices.map(({ document, quote }) => `${document}: ${quote}`).sort()).toEqual([
      'Claims.docx: an adhesive layer',
      'Other.docx: pad 14',
    ]);
    const { choices } = await store.removeChoice('Claims.docx', KEY);
    expect(choices.map(({ document }) => document)).toEqual(['Other.docx']);
  });

  it('keeps all passages of a choice, and reads a file from before there were more', async () => {
    const choice = {
      document: 'Claims.docx',
      key: KEY,
      sha256: sha('x'),
      sheet: 8,
      quote: 'pad 14',
    };
    const more = [{ sheet: 9, quote: 'an adhesive layer' }];
    expect((await store.saveChoice({ ...choice, more })).choices).toMatchObject([
      { ...choice, more },
    ]);
    const [old] = (await store.saveChoice(choice)).choices;
    expect(old).toMatchObject(choice);
    expect(old).not.toHaveProperty('more');
  });

  it('reads only the newest of two choices for one addition, when a shared folder adds a copy', async () => {
    const choice = { document: 'Claims.docx', key: KEY, sha256: sha('x'), quote: 'pad 14' };
    await store.saveChoice(choice);
    const directory = path.join(folder, '.patbeam', 'basis');
    const [name] = await fs.readdir(directory);
    for (const copy of ['0 copy.json', `${name} copy.json`]) {
      const old = { ...choice, quote: 'old', chosenAt: '2020-01-01T00:00:00Z' };
      await fs.writeFile(path.join(directory, copy), JSON.stringify(old));
    }
    expect((await store.read()).choices.map(({ quote }) => quote)).toEqual(['pad 14']);
  });

  it('refuses a path outside the matter, another file type and a wrong key', async () => {
    await fs.writeFile(path.join(folder, 'notes.md'), 'x');
    await expect(store.markSource('../secret.pdf')).rejects.toThrow();
    await expect(store.markSource('notes.md')).rejects.toThrow('Only a PDF or a Word file');
    await expect(store.markSource('.patbeam/x.pdf')).rejects.toThrow();
    await expect(store.removeChoice('Claims.docx', '../../source')).rejects.toThrow();
    await expect(
      store.saveChoice({ document: 'Claims.docx', key: '../x', sha256: sha('x'), quote: 'x' })
    ).rejects.toThrow();
  });

  it('keeps the last answer of the AI service for each document, apart from the choices', async () => {
    const answer = {
      document: 'Claims.docx',
      sha256: sha('x'),
      keys: [KEY],
      unreadSheets: [],
      answer: '[]',
      modelId: 'm',
    };
    await store.saveAnswer(answer);
    await store.saveAnswer({ ...answer, document: 'Other.docx' });
    const { answers, choices } = await store.saveAnswer({ ...answer, answer: '[1]' });
    expect(answers.map(({ document, answer: text }) => `${document}: ${text}`).sort()).toEqual([
      'Claims.docx: [1]',
      'Other.docx: []',
    ]);
    expect(choices).toEqual([]);

    const old = { ...answer, answer: '[2]', answeredAt: '2020-01-01T10:00:00Z' };
    const copy = '.patbeam/basis/suggestions/0 (conflicted copy).json';
    await fs.writeFile(path.join(folder, copy), JSON.stringify(old));
    const read = (await store.read()).answers.find(({ document }) => document === 'Claims.docx');
    expect(read?.answer).toBe('[1]');
    await expect(store.saveAnswer({ ...answer, document: '../Claims.docx' })).rejects.toThrow();
  });

  it('ignores a damaged file', async () => {
    await store.markSource('Application.pdf');
    await fs.writeFile(path.join(folder, '.patbeam/basis/broken.json'), '{');
    expect(await store.read()).toMatchObject({
      source: { document: 'Application.pdf' },
      choices: [],
    });
  });
});
