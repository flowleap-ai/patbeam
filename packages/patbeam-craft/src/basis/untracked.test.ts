import { describe, expect, it } from 'vitest';
import { basisSourceFromDocx, basisTable, buildRedlineModel, checkBasis, type BasisSourceText } from '../index.js';
import { docx } from './testDocx.js';

const DESCRIPTION = 'The device has a titanium sensor. The pad is made of silicone.';
const FILED = [
  '1. A device (10) comprising a housing (12) with a sen-\nsor (14) and a pad, the pad being held in the housing by a spring.',
  '2. The device of claim 1, wherein the pad is made of silicone.',
  '3. The device of claim 2, wherein the spring has a length of 1.5 mm.',
];
const pdf = (claims: string, after = ''): BasisSourceText => ({
  kind: 'pdf',
  pages: [{ sheet: 1, text: DESCRIPTION }, { sheet: 2, text: `Claims\n${claims}` }, ...(after ? [{ sheet: 3, text: after }] : [])],
});
const SOURCE = pdf(FILED.join('\n'));
const CLAIMS = [
  '1. A device comprising a housing with a sensor and a pad, the pad being held in the housing by a {+coil +}spring.',
  '2. The device of claim 1, wherein the pad is made of silicone.',
  '3. The device of claim 2, wherein the spring has a length of 1.5 mm.',
];

function check(claims: string[], text = SOURCE) {
  const result = checkBasis(buildRedlineModel(docx(claims.join('\n'))), { markedSha256: 'a', sha256: 'a', text });
  if (!result.ok) throw new Error(result.reason);
  return result;
}
function differences(claims: string[], text = SOURCE) {
  const { untracked } = check(claims, text);
  if (untracked.status !== 'checked') throw new Error(untracked.reason);
  return untracked.claims.flatMap(({ claim, differences: found }) => found.map(({ before, text: words, after }) => [claim, before, words, after]));
}
const changed = (claim: number, from: string, to: string) => CLAIMS.map((text, at) => (at === claim - 1 ? text.replace(from, to) : text));

describe('amendments with no tracked change', () => {
  it('gives none for claims as filed, with the signs, line ends and page breaks of the PDF', () => {
    expect(differences(CLAIMS)).toEqual([]);
    const twoColumns = FILED.join('\n').replace('made of silicone', 'made\n7 8EP 3 606 289 A1\n5\n10\nof silicone').replace('length of', 'length\n9 10\nof');
    expect(differences(CLAIMS, pdf(twoColumns))).toEqual([]);
    expect(differences(CLAIMS, pdf(FILED.join('\n'), 'Fig. 1\nHousing'))).toEqual([]);
    expect(differences(CLAIMS, basisSourceFromDocx(docx([DESCRIPTION, 'Claims', ...FILED.map((claim) => claim.replace('-\n', ''))].join('\n'))))).toEqual([]);
    expect(differences(['CLAIMS', ...CLAIMS, 'Munich, 2 January 2027'])).toEqual([]);
    for (const heading of ['Reference signs', 'Bezugszeichenliste', 'Abstract']) expect(differences([...CLAIMS, heading, '10', 'device with a new name.'])).toEqual([]);
  });

  it('shows an added word, also when the description has it', () => {
    expect(differences(changed(1, 'a sensor', 'a titanium sensor'))).toEqual([[1, 'a housing with a', 'titanium', 'sensor and a pad,']]);
  });

  it('shows a removed part, a cut end, another value and the feature of another claim', () => {
    expect(differences(changed(1, ' in the housing by', ' by'))).toEqual([[1, 'the pad being held', '', 'by a spring.']]);
    expect(differences(changed(1, ', the pad being held in the housing by a {+coil +}spring', '{+, and a coil+}'))).toHaveLength(1);
    expect(differences(changed(3, '1.5 mm', '15 mm'))).toEqual([[3, 'has a length of', '15 mm.', '']]);
    expect(differences(changed(1, 'by a {+coil +}spring', 'by a {+coil +}spring, wherein the pad is made of silicone'))).toEqual([[1, 'housing by a spring,', '', 'wherein the pad is']]);
  });

  it('leaves out what has a row, and shows a claim with the number that it has now', () => {
    const tracked = ['{-1. A device comprising a housing with a sensor and a pad, the pad being held in the housing by a spring.-}', '{-2-}{+1+}. The device of claim 1, wherein the {+soft +}pad is made of silicone.', '{-3-}{+2+}. The device of claim 2, wherein the steel spring has a length of 1.5 mm.'];
    expect(differences(tracked)).toEqual([[2, 'claim 2, wherein the', 'steel', 'spring has a length']]);
  });

  it('says when a full claim is gone, but not when a tracked change deletes it', () => {
    expect(check(CLAIMS.slice(0, 2)).untracked).toMatchObject({ claims: [], fewerClaims: { filed: 3, document: 2 } });
    expect(check([CLAIMS[0], CLAIMS[1], `{-${CLAIMS[2]}-}`]).untracked).not.toHaveProperty('fewerClaims');
  });

  it('says that it does not know, and never that there is none', () => {
    const scan = pdf(FILED.join('\n'));
    if (scan.kind === 'pdf') scan.pages[1].fromOcr = true;
    expect(check(CLAIMS, scan).untracked).toEqual({ status: 'unknown', reason: 'filed-claims-from-ocr' });
    expect(check(CLAIMS, { kind: 'pdf', pages: [{ sheet: 1, text: DESCRIPTION }] }).untracked).toEqual({ status: 'unknown', reason: 'no-filed-claims' });
    expect(check(['A device with a {+coil +}spring.']).untracked).toEqual({ status: 'unknown', reason: 'no-numbered-claims' });
  });

  it('does not take claims from after the filing as the claims as filed', () => {
    const later = pdf(`${FILED.join('\n')}\nAmended claims in accordance with Rule 137(2) EPC.\n1. A device comprising a housing with a titanium sensor and a pad.`);
    expect(differences(changed(1, 'a sensor', 'a titanium sensor'), later)).toHaveLength(1);
  });

  it.each([
    ['x = a + b', 'x = a - b'], ['x = a + b', 'x = a / b'], ['x ≠ y', 'x = y'], ['1:5', '1/5'], ['1:5', '15'],
    ['2 x 10-6', '2 x 106'], ['10−6', '106'], ['10-20 mm', '1020 mm'], ['- 5 °C', '5 °C'], ['5 ‰', '5'],
    ['5 mPa', '5 MPa'], ['5 mm', '5 Mm'], ['5 T', '5 t'],
  ])('shows a changed sign or unit: %s to %s', (filed, now) => {
    const at = (value: string, claims: string[]) => claims.map((claim) => claim.replace('1.5 mm', value));
    expect(differences(at(filed, CLAIMS), pdf(at(filed, FILED).join('\n')))).toEqual([]);
    expect(differences(at(now, CLAIMS), pdf(at(filed, FILED).join('\n')))).not.toEqual([]);
  });

  it('shows text below a claim that is complete', () => {
    const below = (after: number, text: string) => [...new Set(differences(CLAIMS.flatMap((claim, at) => (at === after - 1 ? [claim, text] : [claim]))).map(([claim]) => claim))];
    expect(below(1, 'The sensor is made of titanium.')).toEqual([1]);
    expect(below(1, 'wherein the sensor is made of titanium')).toEqual([1]);
    expect(below(3, 'wherein the sensor is made of titanium')).toEqual([3]);
    expect(below(3, '4.The device of claim 1, wherein the sensor is made of titanium.')).toEqual([4]);
    expect(below(3, '4 The device of claim 1, wherein the sensor is made of titanium.')).toEqual([3]);
    expect(below(3, '{+4. +}The device of claim 1, wherein the sensor is made of titanium.')).toEqual([3]);
  });

  it('shows a change in a claim that a tracked change deletes only in part', () => {
    expect(differences([CLAIMS[0], CLAIMS[1], '{-3. The device of claim 2,-}', 'wherein the titanium spring has a length of 1.5 mm.'])).toMatchObject([[3, 'claim 2, wherein the', 'titanium', 'spring has a length']]);
    expect(differences([CLAIMS[0].replace('1. ', '{-1. -}').replace('a housing', 'a titanium housing'), CLAIMS[1], CLAIMS[2]])).toMatchObject([[1, 'A device comprising a', 'titanium', 'housing with a sensor']]);
  });

  it('gives none for other ways to write the same claims', () => {
    const steps = ['1. A method comprising the steps:', '1) heating the plate in an oven;', '2) cooling the plate in a bath.', '2. The method of claim 1, wherein the bath has water.'];
    expect(differences([...steps.slice(0, 3), '2. The method of claim 1, wherein the {+cold +}bath has water.'], pdf(steps.join('\n')))).toEqual([]);
    expect(differences(CLAIMS, pdf(FILED.map((claim) => claim.replace('. ', '.')).join('\n')))).toEqual([]);
    expect(differences(changed(3, 'claim 2', 'claims 1, 2'), pdf(FILED.join('\n').replace('claim 2', 'claims 1,2')))).toEqual([]);
    const abbreviated = (claims: string[]) => claims.map((claim) => claim.replace('of 1.5', 'of approx.\n1.5'));
    expect(differences(changed(3, 'of 1.5', 'of approx. 1.5'), pdf(abbreviated(FILED).join('\n'), 'Fig. 1\nHousing'))).toEqual([]);
  });

  it('cannot tell when a page of the claims has no text', () => {
    const pages = (...texts: string[]): BasisSourceText => ({ kind: 'pdf', pages: [DESCRIPTION, ...texts].map((text, at) => ({ sheet: at + 1, text })) });
    const unread = { status: 'unknown', reason: 'filed-claims-have-unread-page' };
    expect(check(CLAIMS, pages(`Claims\n${FILED[0]}`, '', `${FILED[1]}\n${FILED[2]}`)).untracked).toEqual(unread);
    expect(check(CLAIMS, pages(`Claims\n${FILED[0]}\n${FILED[1]}\n3. The device of claim 2, wherein`, '')).untracked).toEqual(unread);
    expect(differences(CLAIMS, pages(`Claims\n${FILED.join('\n')}`, '', ''))).toEqual([]);
  });

  it('is there when no change is tracked', () => {
    const claims = changed(1, 'a sensor', 'a titanium sensor').map((claim) => claim.replace('{+coil +}', ''));
    expect(checkBasis(buildRedlineModel(docx(claims.join('\n'))), { markedSha256: 'a', sha256: 'a', text: SOURCE })).toMatchObject({ ok: false, reason: 'no-tracked-changes', untracked: { claims: [{ claim: 1 }] } });
  });

  it('is in the notes of the basis table', () => {
    expect(basisTable(check(CLAIMS)).notes.join('\n')).not.toContain('not tracked');
    expect(basisTable(check(changed(1, 'a sensor', 'a titanium sensor'))).notes.join('\n')).toContain('Claim 1 has changes that are not tracked');
    expect(basisTable(check(CLAIMS.slice(0, 2))).notes.join('\n')).toContain('3 claims as filed, and this document has 2');
  });
});
