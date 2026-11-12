'use client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { Toaster } from 'sonner';
import { useTranslations } from 'next-intl';
import { setGenericError } from '@/lib/generic-error';
import { ApiError } from '@/lib/api';
import { ValidationMessages } from '@/components/ui/validation';
import { ConfirmHost } from '@/components/common/confirm';

/** Retry network and server errors once; never retry a client error (401/403/404/409/422...). */
function retry(failures: number, error: unknown): boolean {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
  return failures < 1;
}

export function Providers({ children }: { children: React.ReactNode }) {
  const tc = useTranslations('common');
  setGenericError(tc('genericError'));
  const [client] = useState(
    () => new QueryClient({
      defaultOptions: {
        queries: {
          // Data stays fresh for 30s (no refetch when moving between pages) and cached for 10 minutes.
          staleTime: 30_000,
          gcTime: 10 * 60_000,
          retry,
          refetchOnWindowFocus: false,
          refetchOnReconnect: true,
        },
        mutations: { retry: false },
      },
    }),
  );
  return (
    <QueryClientProvider client={client}>
      <ValidationMessages />
      <ConfirmHost />
      {children}
      <Toaster position="bottom-right" richColors closeButton mobileOffset={{ bottom: 'calc(4rem + env(safe-area-inset-bottom))' }} />
    </QueryClientProvider>
  );
}
