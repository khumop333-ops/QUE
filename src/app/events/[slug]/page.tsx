import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';

import { EventCheckout } from '@/components/event-checkout';
import { getPublicEventBySlug } from '@/lib/public-events';

export const dynamic = 'force-dynamic';

const getEvent = cache((slug: string) => getPublicEventBySlug(slug));

interface EventPageProps {
  params: Promise<{ slug: string }>;
}

export async function generateMetadata({ params }: EventPageProps): Promise<Metadata> {
  const { slug } = await params;
  const event = await getEvent(slug);
  if (!event) return { title: 'Event not found' };
  return {
    title: event.title,
    description: event.description?.slice(0, 160) ?? `Tickets for ${event.title} at ${event.venueName}.`,
  };
}

export default async function EventPage({ params }: EventPageProps) {
  const { slug } = await params;
  const event = await getEvent(slug);
  if (!event) notFound();

  return (
    <main className="mx-auto w-full max-w-7xl px-5 pb-16 pt-3 sm:px-8 sm:pt-6">
      <EventCheckout event={event} />
    </main>
  );
}
