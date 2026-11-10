import { FileSearch, ShieldCheck, Table2 } from 'lucide-react';

const POINTS = [
  { icon: FileSearch, title: 'Every claim cited', body: 'Answers link to the exact passage in your documents or the public source.' },
  { icon: Table2, title: 'Review at scale', body: 'Turn a folder of contracts into a grid of cited, editable answers.' },
  { icon: ShieldCheck, title: 'Governed by default', body: 'Per-workspace encryption, role-based access and a full audit trail.' },
];

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid min-h-full lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <aside className="hidden flex-col justify-between border-r border-border bg-surface px-12 py-10 lg:flex">
        <div className="font-display text-2xl">Edura <span className="text-fg-subtle">Legal</span></div>
        <div className="max-w-md">
          <h2 className="font-display text-[34px]">A calm workspace for careful legal work.</h2>
          <ul className="mt-8 space-y-5">
            {POINTS.map(({ icon: Icon, title, body }) => (
              <li key={title} className="flex gap-3">
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent">
                  <Icon className="h-4 w-4" />
                </span>
                <div>
                  <div className="text-sm font-medium">{title}</div>
                  <p className="mt-0.5 text-[13px] leading-relaxed text-fg-muted">{body}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
        <p className="text-xs text-fg-subtle">Edura Legal assists qualified professionals. It does not give legal advice.</p>
      </aside>
      <main className="flex items-center justify-center px-5 py-10">
        <div className="w-full max-w-sm">
          <div className="mb-8 font-display text-2xl lg:hidden">Edura <span className="text-fg-subtle">Legal</span></div>
          {children}
        </div>
      </main>
    </div>
  );
}
