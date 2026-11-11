'use client';
import { useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import type { FileDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { EmptyState, Spinner } from '@/components/ui';
import { FileDrawer } from '@/components/vault/FileDrawer';

/**
 * A stable link to one file, used where only the file id is known (citations in the add-ins, notifications).
 * Vault files open in their project with the file drawer; other files (e.g. Assist uploads) open here.
 */
export default function FileLinkPage() {
  const { fileId } = useParams<{ fileId: string }>();
  const router = useRouter();
  const file = useQuery({ queryKey: ['file', fileId], queryFn: () => api.get<FileDTO>(`/files/${fileId}`), retry: false });

  useEffect(() => {
    if (file.data?.projectId) router.replace(`/vault/${file.data.projectId}?file=${encodeURIComponent(file.data.id)}`);
  }, [file.data, router]);

  if (file.isLoading || file.data?.projectId) {
    return <div className="flex flex-1 items-center justify-center"><Spinner /></div>;
  }
  if (file.error || !file.data) {
    return <EmptyState title="File not available" description={file.error ? errorMessage(file.error) : 'This file does not exist or you no longer have access to it.'} />;
  }
  return <FileDrawer fileId={file.data.id} onClose={() => router.back()} />;
}
