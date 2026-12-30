/** Format integer cents as South African Rand without floating-point money. */
export function formatZar(cents: number): string {
  if (!Number.isSafeInteger(cents)) {
    throw new TypeError('ZAR amounts must be safe integer cents');
  }

  const negative = cents < 0;
  const absoluteCents = Math.abs(cents);
  const rand = Math.floor(absoluteCents / 100);
  const remainder = absoluteCents % 100;
  const groupedRand = new Intl.NumberFormat('en-ZA', {
    useGrouping: true,
  }).format(rand);

  return `${negative ? '-' : ''}R ${groupedRand},${remainder
    .toString()
    .padStart(2, '0')}`;
}
