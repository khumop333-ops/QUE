import { timingSafeEqual } from 'node:crypto';

export function hasValidCronAuthorization(
  request: Request,
  secret: string,
): boolean {
  const provided = request.headers.get('authorization') ?? '';
  const expected = `Bearer ${secret}`;
  const providedBuffer = Buffer.from(provided, 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');
  return (
    providedBuffer.length === expectedBuffer.length &&
    timingSafeEqual(providedBuffer, expectedBuffer)
  );
}
