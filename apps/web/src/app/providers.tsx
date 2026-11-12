'use client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { Toaster } from 'sonner';
import { useTranslations } from 'next-intl';
import { setGenericError } from '@/lib/generic-error';

export function Providers({ children }: { children: React.ReactNode }) {
  const tc = useTranslations('common');
  setGenericError(tc('genericError'));
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { staleTime: 15_000, retry: 1, refetchOnWindowFocus: false } } }),
  );
  return (
    <QueryClientProvider client={client}>
      {children}
      <Toaster position="bottom-right" richColors closeButton mobileOffset={{ bottom: 'calc(4rem + env(safe-area-inset-bottom))' }} />
    </QueryClientProvider>
  );
}
