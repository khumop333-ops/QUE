import Link from 'next/link';

export function Brand({ inverse = false }: { inverse?: boolean }) {
  return (
    <Link
      href="/"
      className={`inline-flex items-center gap-2.5 rounded-md font-black tracking-[-0.04em] ${
        inverse ? 'text-white' : 'text-ink'
      }`}
      aria-label="CUE home"
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 32 32"
        className="h-8 w-8"
        fill="none"
      >
        <path
          d="M5 8.5A2.5 2.5 0 0 1 7.5 6h17A2.5 2.5 0 0 1 27 8.5v4a3.5 3.5 0 0 0 0 7v4a2.5 2.5 0 0 1-2.5 2.5h-17A2.5 2.5 0 0 1 5 23.5v-4a3.5 3.5 0 0 0 0-7v-4Z"
          fill="#d9f99d"
        />
        <path
          d="M18.5 11.5 13 20.5M18.5 16l-2 3.5"
          stroke="#174d3b"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
      </svg>
      <span className="text-2xl">CUE</span>
    </Link>
  );
}
