import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="mx-auto flex max-w-2xl flex-col items-center px-5 py-24 text-center">
      <p className="text-sm font-bold uppercase tracking-[0.2em] text-forest">404</p>
      <h1 className="mt-4 text-4xl font-black tracking-tight">This page isn’t on the guest list.</h1>
      <p className="mt-4 text-ink/60">The event may have moved, or the link may be incomplete.</p>
      <Link
        href="/"
        className="mt-8 rounded-full bg-forest px-6 py-3 text-sm font-bold text-white"
      >
        Browse events
      </Link>
    </main>
  );
}
