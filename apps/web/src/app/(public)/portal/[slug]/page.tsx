'use client';
import { useParams } from 'next/navigation';
import { PortalForm } from '@/components/intake/PortalForm';

export default function PortalPage() {
  const { slug } = useParams<{ slug: string }>();
  return <PortalForm slug={slug} />;
}
