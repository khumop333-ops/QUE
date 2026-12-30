import Link from 'next/link';

import { formatEventDate, formatEventDateTime } from '@/lib/event-format';
import { getPublicEvents } from '@/lib/public-events';
import type { PublicEventSummary } from '@/lib/event-types';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  let eventList: PublicEventSummary[] = [];
  let unavailable = false;
  try {
    eventList = await getPublicEvents();
  } catch {
    unavailable = true;
  }

  return (
    <main className="mx-auto w-full max-w-7xl px-5 pb-16 pt-5 sm:px-8 sm:pt-10">
      <section className="relative overflow-hidden rounded-[2rem] bg-forest px-6 py-10 text-white sm:px-10 sm:py-14">
        <div className="absolute -right-20 -top-24 h-80 w-80 rounded-full border-[54px] border-lime/10" />
        <div className="absolute -bottom-28 left-1/3 h-64 w-64 rounded-full bg-lime/10" />
        <div className="relative max-w-2xl">
          <p className="text-xs font-bold uppercase tracking-[0.22em] text-lime">Your next good time</p>
          <h1 className="mt-4 text-4xl font-black leading-[1.02] tracking-[-0.05em] sm:text-6xl">
            Great events.<br />Easy entry.
          </h1>
          <p className="mt-5 max-w-lg text-sm leading-6 text-white/70 sm:text-base">
            Find an event, choose your tickets, and check out securely with Yoco. Your tickets stay together when it’s time to enter.
          </p>
          <a
            href="#events"
            className="mt-8 inline-flex rounded-full bg-lime px-6 py-3 text-sm font-black text-forest transition hover:bg-white"
          >
            Find an event <span className="ml-2" aria-hidden="true">↓</span>
          </a>
        </div>
      </section>

      <section id="events" className="mt-12 scroll-mt-6">
        <div className="flex items-end justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.18em] text-forest">What’s on</p>
            <h2 className="mt-2 text-3xl font-black tracking-[-0.04em]">Upcoming events</h2>
          </div>
          <span className="text-xs font-semibold text-ink/40">
            {unavailable ? '—' : `${eventList.length} events`}
          </span>
        </div>

        {unavailable ? (
          <div className="mt-6 rounded-2xl border border-ink/10 bg-white p-6 text-sm leading-6 text-ink/55">
            Events are temporarily unavailable. Please check back shortly or use your event link.
          </div>
        ) : eventList.length === 0 ? (
          <div className="mt-6 rounded-2xl border border-dashed border-ink/15 bg-white/60 p-8 text-center">
            <p className="font-black">No upcoming events yet.</p>
            <p className="mt-2 text-sm text-ink/50">Check back soon for the next CUE event.</p>
          </div>
        ) : (
          <div className="mt-6 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {eventList.map((event) => (
              <Link
                key={event.id}
                href={`/events/${event.slug}`}
                className="group overflow-hidden rounded-3xl border border-ink/10 bg-white shadow-sm transition hover:-translate-y-1 hover:shadow-xl hover:shadow-ink/10"
              >
                <div className="relative flex h-40 flex-col justify-between overflow-hidden bg-forest p-5 text-white">
                  {event.posterUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={event.posterUrl} alt="" className="absolute inset-0 h-full w-full object-cover opacity-70" />
                  ) : (
                    <div className="absolute -right-10 -top-16 h-44 w-44 rounded-full border-[28px] border-lime/15" />
                  )}
                  <div className="relative flex items-start justify-between gap-3">
                    <span className="rounded-full bg-white/15 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider backdrop-blur">
                      {event.organizerName}
                    </span>
                    <span className="rounded-full bg-lime px-2.5 py-1 text-[10px] font-black text-forest">
                      {event.status === 'sold_out' ? 'Sold out' : 'View event'}
                    </span>
                  </div>
                  <p className="relative mt-auto text-xs font-semibold text-lime">{formatEventDate(event.startsAt)}</p>
                </div>
                <div className="p-5">
                  <h3 className="text-xl font-black leading-tight tracking-[-0.03em] group-hover:text-forest">{event.title}</h3>
                  <p className="mt-3 text-xs leading-5 text-ink/55">{formatEventDateTime(event.startsAt)}</p>
                  <p className="mt-1 text-xs leading-5 text-ink/45">{event.venueName} · {event.city}</p>
                  <span className="mt-5 inline-flex items-center text-xs font-black text-forest">
                    Get tickets <span className="ml-1" aria-hidden="true">→</span>
                  </span>
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
