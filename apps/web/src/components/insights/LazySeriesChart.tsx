'use client';
import dynamic from 'next/dynamic';
import { Skeleton } from '@/components/ui';

/** recharts loads on demand; until then a block the size of the chart holds its place. Give the parent a height. */
export const LazySeriesChart = dynamic(() => import('./SeriesChart'), {
  ssr: false,
  loading: () => <Skeleton className="h-full w-full rounded-md" />,
});
