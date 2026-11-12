'use client';
// Phase 6 — Settings → Language (profile choice for everyone; workspace default and re-embedding for admins).
// API used (to be added by the API owner, see the Phase 6 report):
//   PATCH /api/auth/me/locale   { locale: 'en' | 'de' | 'fr' | 'es' | 'it' | 'pt' | null }   (null = use the workspace default)
//   GET/PUT /api/admin/settings  (existing; WorkspaceSettings.defaultLocale)
//   POST /api/admin/reembed     {}  → { queued: number, model: string }   (opt-in; enqueues a 'workspace' reembed job)
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient, useMutation, useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { LOCALES, LOCALE_NATIVE_NAMES, resolveLocale, type Locale, type WorkspaceSettings } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, isAdminRole, useMe } from '@/lib/hooks';
import { writeLocaleCookie } from '@/i18n/cookie';
import { Button, Select, SettingsCard, SettingsRow, SettingsSection } from '@/components/ui';
import { confirmAsync } from '@/components/common/confirm';

const NONE = '';

export function LanguageSection() {
  const tr = useTranslations('language');
  const router = useRouter();
  const qc = useQueryClient();
  const me = useMe();
  const admin = isAdminRole(me.data?.role);

  const userLocale = ((me.data?.user as { locale?: string | null } | undefined)?.locale ?? null) as Locale | null;
  const [choice, setChoice] = useState<string | null>(null);
  const shown = choice ?? userLocale ?? NONE;

  const saveProfile = useMutation({
    mutationFn: (locale: Locale | null) => api.patch<void>('/auth/me/locale', { locale }),
    onSuccess: (_data, locale) => {
      const effective = resolveLocale({ userLocale: locale, workspaceDefault: me.data?.settings.defaultLocale });
      writeLocaleCookie(effective);
      setChoice(null);
      qc.invalidateQueries({ queryKey: ['me'] });
      toast.success(tr('saved'));
      router.refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const workspaceSetting = useQuery({
    queryKey: ['admin', 'settings'],
    queryFn: () => api.get<WorkspaceSettings>('/admin/settings'),
    enabled: admin,
  });
  const [defaultChoice, setDefaultChoice] = useState<Locale | null>(null);
  const shownDefault = defaultChoice ?? workspaceSetting.data?.defaultLocale ?? me.data?.settings.defaultLocale ?? 'en';

  const saveDefault = useMutation({
    mutationFn: async (locale: Locale) => {
      const current = await api.get<WorkspaceSettings>('/admin/settings');
      return api.put<WorkspaceSettings>('/admin/settings', { ...current, defaultLocale: locale });
    },
    onSuccess: (data) => {
      qc.setQueryData(['admin', 'settings'], data);
      qc.invalidateQueries({ queryKey: ['me'] });
      setDefaultChoice(null);
      toast.success(tr('workspaceSaved'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const reembed = useMutation({
    mutationFn: () => api.post<{ queued: number; model: string }>('/admin/reembed', {}),
    onSuccess: (r) => toast.success(tr('reembedQueued', { count: r.queued })),
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <div className="flex flex-col gap-10">
      <SettingsSection title={tr('title')} description={tr('description')}>
        <SettingsCard>
          <SettingsRow label={tr('yourLanguage')} description={tr('profileHint')} htmlFor="lang-user">
            <Select
              id="lang-user"
              className="w-48"
              value={shown}
              onChange={(e) => setChoice(e.target.value)}
            >
              <option value={NONE}>{tr('useWorkspaceDefault')}</option>
              {LOCALES.map((l) => (
                <option key={l} value={l}>{LOCALE_NATIVE_NAMES[l]}</option>
              ))}
            </Select>
            <Button
              loading={saveProfile.isPending}
              disabled={choice === null || choice === (userLocale ?? NONE)}
              onClick={() => saveProfile.mutate(shown === NONE ? null : (shown as Locale))}
            >
              {tr('save')}
            </Button>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      {admin && (
        <SettingsSection title={tr('workspaceTitle')} description={tr('workspaceDescription')}>
          <SettingsCard>
            <SettingsRow label={tr('workspaceDefault')} htmlFor="lang-ws">
              <Select
                id="lang-ws"
                className="w-48"
                value={shownDefault}
                onChange={(e) => setDefaultChoice(e.target.value as Locale)}
              >
                {LOCALES.map((l) => (
                  <option key={l} value={l}>{LOCALE_NATIVE_NAMES[l]}</option>
                ))}
              </Select>
              <Button
                loading={saveDefault.isPending}
                disabled={defaultChoice === null || defaultChoice === workspaceSetting.data?.defaultLocale}
                onClick={() => defaultChoice && saveDefault.mutate(defaultChoice)}
              >
                {tr('save')}
              </Button>
            </SettingsRow>
            <SettingsRow label={tr('reembedTitle')} description={tr('reembedDescription')}>
              <Button
                variant="secondary"
                loading={reembed.isPending}
                onClick={() => {
                  void confirmAsync(tr('reembedConfirm')).then((ok) => { if (ok) reembed.mutate(); });
                }}
              >
                {tr('reembedButton')}
              </Button>
            </SettingsRow>
          </SettingsCard>
        </SettingsSection>
      )}
    </div>
  );
}
