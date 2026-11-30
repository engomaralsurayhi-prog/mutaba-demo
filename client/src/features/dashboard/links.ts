/** Builds an in-app link that keeps the global site filter. */
export function withSite(path: string, site: string | undefined | null, extra: Record<string, string> = {}): string {
  const sp = new URLSearchParams();
  if (site) sp.set('site', site);
  for (const [k, v] of Object.entries(extra)) sp.set(k, v);
  const s = sp.toString();
  return s ? `${path}?${s}` : path;
}
