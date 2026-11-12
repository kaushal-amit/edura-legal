'use client';
/** Entry for /addin/word and /addin/outlook: waits for Office.js (or the harness), then the sign-in gate, then the pane. */
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useAddinAuth } from './api';
import { officeRuntime, type AddinRuntime } from './office';
import { ConnectScreen, LoadingPane, Notice } from './ui';
import { HarnessFrame } from './harness/HarnessFrame';
import { OutlookPane } from './OutlookPane';
import { WordPane } from './WordPane';

export function AddinApp({ kind }: { kind: 'word' | 'outlook' }) {
  const t = useTranslations('addin');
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
  if (!rt) body = <LoadingPane label={t('app.starting', { product })} />;
  else if (rt.host !== kind && !rt.harness) {
    body = (
      <div className="mx-auto flex h-dvh max-w-md flex-col justify-center gap-3 bg-bg p-6 text-fg">
        <div className="font-display text-3xl">{t('app.title', { product })}</div>
        <Notice tone={rt.officeMissing ? 'error' : 'info'}>
          {rt.officeMissing
            ? t('app.officeMissing')
            : rt.host
              ? t('app.wrongHost', { product, host: rt.host === 'word' ? 'Word' : 'Outlook' })
              : t('app.installHint', { product })}
        </Notice>
        {!rt.host && (
          <p className="text-[13px] text-fg-muted">
            {t.rich('app.devHint', { product, link: () => <a className="text-accent underline" href={`/addin/${kind}?harness=1`}>/addin/{kind}?harness=1</a> })}
          </p>
        )}
      </div>
    );
  } else if (status === 'loading') body = <LoadingPane label={t('app.connecting')} />;
  else if (status === 'signedOut') body = <ConnectScreen product={product} />;
  else body = kind === 'word' ? <WordPane /> : <OutlookPane />;

  return rt?.harness ? <HarnessFrame kind={kind}>{body}</HarnessFrame> : <>{body}</>;
}
