import { useMemo } from 'react';

import { readFinding } from '@/lib/automation-finding';

type ReadableFinding = ReturnType<typeof readFinding>;

/** What a check measured of a finding: its values on one line, then its lists. */
export function FindingFacts({ facts, lists }: Pick<ReadableFinding, 'facts' | 'lists'>) {
  return (
    <>
      {facts.length > 0 && <p className="text-muted-foreground">{facts.join(' · ')}</p>}
      {lists.map(({ label, items, more }) => (
        <div key={label} className="text-muted-foreground">
          <p>{label}</p>
          <ul className="pl-3">
            {items.map((item) => (
              <li key={item}>{item}</li>
            ))}
            {more > 0 && <li>+{more}</li>}
          </ul>
        </div>
      ))}
    </>
  );
}

/** A finding of an automation's check: what it is about, and what was measured. */
export function FindingText({ content }: { content: string }) {
  const { title, facts, lists } = useMemo(() => readFinding(content), [content]);
  return (
    <div className="min-w-0 break-words" data-testid="automation-finding">
      <p className="text-foreground font-mono">{title}</p>
      <FindingFacts facts={facts} lists={lists} />
    </div>
  );
}
