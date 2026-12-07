/** Preserve literal percent sequences; decode only when the exact bank does not exist. */
export function resolveBankRouteSlug(slug: string, exists: (candidate: string) => boolean): string {
 if (!slug.includes('%') || exists(slug)) return slug;
 try {
  const decoded = decodeURIComponent(slug);
  return decoded !== slug && exists(decoded) ? decoded : slug;
 } catch {
  return slug;
 }
}
