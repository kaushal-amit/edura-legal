'use client';
import { useParams } from 'next/navigation';
import { PortalStatus } from '@/components/intake/PortalStatus';

export default function PortalStatusPage() {
  const { token } = useParams<{ token: string }>();
  return <PortalStatus token={token} />;
}
