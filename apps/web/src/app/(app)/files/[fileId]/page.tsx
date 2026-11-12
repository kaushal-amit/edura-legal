'use client';
import { useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import type { FileDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import dynamic from 'next/dynamic';
import { EmptyState, PageSkeleton } from '@/components/ui';

const FileDrawer = dynamic(() => import('@/components/vault/FileDrawer').then((m) => m.FileDrawer));

/**
 * A stable link to one file, used where only the file id is known (citations in the add-ins, notifications).
 * Vault files open in their project with the file drawer; other files (e.g. Assist uploads) open here.
 */
export default function FileLinkPage() {
  const { fileId } = useParams<{ fileId: string }>();
  const router = useRouter();
  const t = useTranslations('portal');
  const file = useQuery({ queryKey: ['file', fileId], queryFn: () => api.get<FileDTO>(`/files/${fileId}`), retry: false });

  useEffect(() => {
    if (file.data?.projectId) router.replace(`/vault/${file.data.projectId}?file=${encodeURIComponent(file.data.id)}`);
  }, [file.data, router]);

  if (file.isLoading || file.data?.projectId) {
    return <PageSkeleton variant="detail" />;
  }
  if (file.error || !file.data) {
    return <EmptyState title={t('fileNotAvailable')} description={file.error ? errorMessage(file.error) : t('fileNoAccess')} />;
  }
  return <FileDrawer fileId={file.data.id} onClose={() => router.back()} />;
}
