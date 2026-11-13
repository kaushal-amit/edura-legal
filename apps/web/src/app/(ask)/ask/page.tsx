import type { Metadata } from 'next';
import { AskLegalApp } from '@/components/ask-legal/AskLegalApp';

export const metadata: Metadata = { title: 'Ask Legal' };

export default function AskPage() {
  return <AskLegalApp />;
}
