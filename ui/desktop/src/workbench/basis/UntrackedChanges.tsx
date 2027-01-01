import { type UntrackedAmendments, untrackedNote } from '@patbeam/craft';
import { actionClass } from './styles';

const MAX_DIFFERENCES = 6;

/** Says that the list is not complete: some amendments have no tracked change, so they have no row. */
export function UntrackedChanges({
  untracked,
  hasVersion,
  onCompare,
}: {
  untracked: UntrackedAmendments;
  /** The rows are the changes since a version that the person chose. */
  hasVersion: boolean;
  /** Absent when there is no history, or when the choice of a version is already open. */
  onCompare?: () => void;
}) {
  const note = untrackedNote(untracked);
  if (!note) return null;
  if (untracked.status === 'unknown') {
    return <p className="mx-2 mt-2 px-2.5 text-xs leading-[17px] text-text-secondary">{note}</p>;
  }
  const differences = untracked.claims.flatMap(({ claim, differences: found }) =>
    found.map((difference) => ({ claim, ...difference }))
  );
  const more = differences.length - MAX_DIFFERENCES;
  return (
    <section
      aria-label="Changes that are not tracked"
      className="mx-2 mt-2 flex flex-col items-start gap-1.5 rounded-lg bg-background-warning/15 px-2.5 py-2 text-xs leading-[17px] text-text-primary"
    >
      <p className="font-medium">
        {hasVersion
          ? 'The version that you chose already has changes, so this list is not complete'
          : 'This list is not complete'}
      </p>
      <p>{note}</p>
      {differences.length > 0 && (
        <ul className="flex flex-col gap-1 [overflow-wrap:anywhere]">
          {differences.slice(0, MAX_DIFFERENCES).map(({ claim, before, text, after }, index) => (
            <li key={index}>
              Claim {claim}: … {before}{' '}
              {text ? <strong className="font-semibold">{text}</strong> : <em>(text differs)</em>}{' '}
              {after}
              {after && ' …'}
            </li>
          ))}
          {more > 0 && <li>and {more} more</li>}
        </ul>
      )}
      <p>
        {hasVersion
          ? 'Choose an earlier version, from before all amendments.'
          : 'They can be accepted changes, or text typed while Track Changes was off.'}
      </p>
      {onCompare && (
        <button type="button" className={actionClass} onClick={onCompare}>
          Compare with an earlier version
        </button>
      )}
    </section>
  );
}
