'use client';
// Phase 13 — A1: starter packs. The chooser sits in the setup checklist; StarterPackAction sits next to the first action
// of an empty page (Vault, Contracts, Matters, Intake, Chronologies, Workflows) for owners and admins.
import { useTranslations } from 'next-intl';
import { Briefcase, Building2, Sparkles, Trash2 } from 'lucide-react';
import type { StarterPackId } from '@edura/shared';
import { useActivation, useLoadStarterPack, useRemoveSamples } from '@/lib/activation';
import { useConfirm } from '@/components/common/confirm';
import { Button, Card } from '@/components/ui';
import { cn } from '@/lib/utils';

export type StarterArea = 'vault' | 'contracts' | 'matters' | 'intake' | 'chronologies' | 'workflows';

function useStarterMessages() {
  const t = useTranslations('activationP13.starter');
  return { loaded: t('loaded'), already: t('already') };
}

/** Two pack cards (in-house first). Shown in the checklist while no pack is loaded. */
export function StarterPackChooser({ className, only }: { className?: string; only?: StarterPackId[] }) {
  const t = useTranslations('activationP13.starter');
  const load = useLoadStarterPack(useStarterMessages());
  const packs = ([{ id: 'in_house', icon: Building2 }, { id: 'law_firm', icon: Briefcase }] as { id: StarterPackId; icon: typeof Building2 }[])
    .filter((p) => !only || only.includes(p.id));
  return (
    <div className={cn('grid gap-3', packs.length > 1 && 'sm:grid-cols-2', className)}>
      {packs.map(({ id, icon: Icon }) => (
        <Card key={id} className="flex flex-col p-4">
          <div className="flex items-center gap-2 text-ui font-medium text-fg">
            <Icon className="h-4 w-4 shrink-0 text-fg-subtle" aria-hidden />{t(`${id}.name`)}
          </div>
          <p className="mt-1 flex-1 text-xs leading-relaxed text-fg-muted">{t(`${id}.desc`)}</p>
          <div className="mt-3">
            <Button size="sm" variant={id === packs[0]!.id ? 'primary' : 'secondary'} loading={load.isPending && load.variables === id}
              disabled={load.isPending} onClick={() => load.mutate(id)} aria-label={t(id === 'in_house' ? 'loadInHouse' : 'loadLawFirm')}>
              {t('load')}
            </Button>
          </div>
        </Card>
      ))}
    </div>
  );
}

/** "Remove sample content" (one click, after a confirmation). */
export function RemoveSamplesButton({ size = 'sm' }: { size?: 'sm' | 'md' }) {
  const t = useTranslations('activationP13.starter');
  const ask = useConfirm();
  const remove = useRemoveSamples(t('removed'));
  return (
    <Button variant="ghost" size={size} loading={remove.isPending}
      onClick={() => void ask(t('removeConfirm'), { confirmLabel: t('remove') }).then((ok) => ok && remove.mutate())}>
      <Trash2 className="h-3.5 w-3.5" />{t('remove')}
    </Button>
  );
}

/**
 * Wraps an empty page's own action and adds the matching starter action for owners and admins while no starter pack
 * is loaded. Members and viewers see only the page's action.
 */
export function StarterPackAction({ area, children }: { area: StarterArea; children?: React.ReactNode }) {
  const t = useTranslations('activationP13.starter');
  const a = useActivation().data;
  const load = useLoadStarterPack(useStarterMessages());
  const show = !!a?.canManagePacks && !a.packs.some((p) => p.loaded);
  if (!show) return <>{children}</>;
  // Chronologies are litigation work: offer the firm pack there; elsewhere follow the checklist's team type.
  const pack: StarterPackId = area === 'chronologies' ? 'law_firm' : area === 'intake' ? 'in_house' : a.profile;
  return (
    <div className="flex flex-col items-center gap-2">
      <div className="flex flex-wrap items-center justify-center gap-2">
        {children}
        <Button variant={children ? 'secondary' : 'primary'} loading={load.isPending} onClick={() => load.mutate(pack)}>
          <Sparkles className="h-4 w-4" />{t(pack === 'in_house' ? 'loadInHouse' : 'loadLawFirm')}
        </Button>
      </div>
      <p className="max-w-sm text-xs text-fg-subtle">{t(`hint.${area}`)}</p>
    </div>
  );
}
