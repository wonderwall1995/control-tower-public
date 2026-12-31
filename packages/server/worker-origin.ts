// The GitHub Worker address the log collector accepts (REQ-0003); Settings checks the same rule when saving (REQ-0027).
export function workerOrigin(raw: string): string {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.workers.dev') || url.username || url.password || url.port || url.search || url.hash || !['', '/'].includes(url.pathname)) throw new Error('Use an HTTPS workers.dev origin');
  return url.origin;
}
