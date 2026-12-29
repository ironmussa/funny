import type { ReactNode } from 'react';

/** The grid the card stories share: every card at about a thread's width, side by side. */
export function CardGallery({ children }: { children: ReactNode }) {
  return (
    <div className="bg-background grid grid-cols-[repeat(auto-fill,minmax(30rem,1fr))] items-start gap-6 p-6">
      {children}
    </div>
  );
}

/** One card under the name of its case. */
export function CardCase({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section className="min-w-0 space-y-2" data-testid="card-case">
      <h3 className="text-muted-foreground text-xs">{name}</h3>
      {children}
    </section>
  );
}

/** The cases of a record, by name. */
export function CardCases({ cases }: { cases: Record<string, ReactNode> }) {
  return Object.entries(cases).map(([name, card]) => (
    <CardCase key={name} name={name}>
      {card}
    </CardCase>
  ));
}
