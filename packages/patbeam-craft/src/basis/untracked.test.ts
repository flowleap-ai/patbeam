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

  it('is in the notes of the basis table', () => {
    expect(basisTable(check(CLAIMS)).notes.join('\n')).not.toContain('not tracked');
    expect(basisTable(check(changed(1, 'a sensor', 'a titanium sensor'))).notes.join('\n')).toContain('Claim 1 has changes that are not tracked');
    expect(basisTable(check(CLAIMS.slice(0, 2))).notes.join('\n')).toContain('3 claims as filed, and this document has 2');
  });
});
