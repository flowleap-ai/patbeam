import type { LostBasisChoice } from '@patbeam/craft';
import type { BasisContextValue } from './basisContext';
import { actionClass } from './styles';

function reasonText(
  { reason, passages }: LostBasisChoice,
  unreadSheets: readonly number[]
): string {
  if (reason === 'no-row') {
    return 'Its amendment was changed, accepted or removed. If you still need the passage, choose it again in the correct row.';
  }
  return passages.some(({ sheet }) => sheet !== undefined && unreadSheets.includes(sheet))
    ? 'Its page has no text now. Read the page with OCR to see the passage in its row again.'
    : 'PatBeam cannot find these words in the application.';
}

/** The passages that the person chose and that are in no row now. */
export function LostChoices({
  choices,
  unreadSheets,
  documentPath,
  basis,
}: {
  choices: readonly LostBasisChoice[];
  unreadSheets: readonly number[];
  documentPath: string;
  basis: BasisContextValue;
}) {
  if (choices.length === 0) return null;
  return (
    <section
      aria-label="Chosen passages with no row"
      className="mx-2 mt-2 flex flex-col gap-2 rounded-lg bg-background-warning/15 px-2.5 py-2 text-xs leading-[17px] text-text-primary"
    >
      <p className="font-medium">
        {choices.length === 1
          ? '1 passage that you chose is not used now'
          : `${choices.length} passages that you chose are not used now`}
      </p>
      {choices.map((choice) => (
        <div key={choice.key}>
          {choice.passages.map((passage, index) => (
            <q key={index} className="block [overflow-wrap:anywhere]">
              {passage.quote}
            </q>
          ))}
          <p className="mt-0.5">{reasonText(choice, unreadSheets)}</p>
          <div className="mt-1 flex flex-wrap gap-1.5">
            <button
              type="button"
              className={actionClass}
              onClick={() => basis.showPlace(choice.passages[0])}
            >
              Show
            </button>
            <button
              type="button"
              className={actionClass}
              onClick={() => basis.removeChoice({ document: documentPath, key: choice.key })}
            >
              Remove
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}
