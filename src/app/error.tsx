'use client';

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="mx-auto flex max-w-xl flex-col items-center px-5 py-24 text-center">
      <p className="text-xs font-bold uppercase tracking-[0.18em] text-forest">Something went wrong</p>
      <h1 className="mt-4 text-3xl font-black tracking-tight">We couldn’t load this page</h1>
      <p className="mt-4 text-sm leading-6 text-ink/60">
        Please try again. If the problem continues, use your event link or contact the organizer.
      </p>
      <button type="button" onClick={reset} className="mt-7 rounded-full bg-forest px-6 py-3 text-sm font-bold text-white">
        Try again
      </button>
    </main>
  );
}
