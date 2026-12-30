const dateTimeFormatter = new Intl.DateTimeFormat('en-ZA', {
  timeZone: 'Africa/Johannesburg',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

const dateFormatter = new Intl.DateTimeFormat('en-ZA', {
  timeZone: 'Africa/Johannesburg',
  weekday: 'short',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});

function asDate(value: string | Date): Date {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new TypeError('Invalid date');
  return date;
}

/** Format an event timestamp explicitly in South African local time. */
export function formatEventDateTime(value: string | Date): string {
  return dateTimeFormatter.format(asDate(value));
}

/** Format an event date without a time for compact event cards. */
export function formatEventDate(value: string | Date): string {
  return dateFormatter.format(asDate(value));
}
