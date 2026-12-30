/** Accept only HTTPS Yoco-hosted checkout redirects. */
export function parseYocoRedirectUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Invalid Yoco checkout URL');
  }
  const yocoHost =
    url.hostname === 'yoco.com' || url.hostname.endsWith('.yoco.com');
  if (url.protocol !== 'https:' || !yocoHost || url.username || url.password) {
    throw new Error('Invalid Yoco checkout URL');
  }
  return url.toString();
}
