import { AddinApp } from '@/components/addin/AddinApp';

export const metadata = { title: 'Edura for Outlook' };

export default function OutlookAddinPage() {
  return <AddinApp kind="outlook" />;
}
