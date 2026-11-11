'use client';
/** Entry for /addin/word and /addin/outlook: waits for Office.js (or the harness), then the sign-in gate, then the pane. */
import { useEffect, useState } from 'react';
import { useAddinAuth } from './api';
import { officeRuntime, type AddinRuntime } from './office';
import { ConnectScreen, LoadingPane, Notice } from './ui';
import { HarnessFrame } from './harness/HarnessFrame';
import { OutlookPane } from './OutlookPane';
import { WordPane } from './WordPane';

export function AddinApp({ kind }: { kind: 'word' | 'outlook' }) {
  const [rt, setRt] = useState<AddinRuntime | null>(null);
  const { status, init } = useAddinAuth();

  useEffect(() => {
    let alive = true;
    void officeRuntime(kind).then((r) => { if (alive) setRt(r); });
    return () => { alive = false; };
  }, [kind]);

  useEffect(() => {
    if (rt && (rt.host === kind || rt.harness)) void init();
  }, [rt, kind, init]);

  const product = kind === 'word' ? 'Word' : 'Outlook';
  let body: React.ReactNode;
  if (!rt) body = <LoadingPane label={`Starting Edura for ${product}…`} />;
  else if (rt.host !== kind && !rt.harness) {
    body = (
      <div className="mx-auto flex h-dvh max-w-md flex-col justify-center gap-3 bg-bg p-6 text-fg">
        <div className="font-display text-3xl">Edura for {product}</div>
        <Notice tone={rt.officeMissing ? 'error' : 'info'}>
          {rt.officeMissing
            ? 'Office.js could not be loaded. Check your network connection and reload the add-in.'
            : rt.host
              ? `This task pane belongs in ${product}, but it was opened in ${rt.host === 'word' ? 'Word' : 'Outlook'}.`
              : `This page runs inside ${product} as an add-in. Install it from Edura → Settings → Office add-ins.`}
        </Notice>
        {!rt.host && (
          <p className="text-[13px] text-fg-muted">
            Developers: open <a className="text-accent underline" href={`/addin/${kind}?harness=1`}>/addin/{kind}?harness=1</a> to try the pane in this browser with a simulated {product}.
          </p>
        )}
      </div>
    );
  } else if (status === 'loading') body = <LoadingPane label="Connecting…" />;
  else if (status === 'signedOut') body = <ConnectScreen product={product} />;
  else body = kind === 'word' ? <WordPane /> : <OutlookPane />;

  return rt?.harness ? <HarnessFrame kind={kind}>{body}</HarnessFrame> : <>{body}</>;
}
