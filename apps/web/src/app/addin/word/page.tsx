import { AddinApp } from '@/components/addin/AddinApp';

export const metadata = { title: 'Edura for Word' };

export default function WordAddinPage() {
  return <AddinApp kind="word" />;
}
