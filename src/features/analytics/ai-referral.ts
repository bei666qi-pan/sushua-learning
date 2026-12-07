export type DiscoveryArrival = 'chatgpt' | 'claude' | 'perplexity' | 'other' | 'unknown';

/** Keep only a known channel; never persist the query or complete source URL. */
export function discoveryArrival(search: string, referrer: string): DiscoveryArrival {
  const source = new URLSearchParams(search).get('utm_source')?.trim().toLowerCase();
  const known: Record<string, DiscoveryArrival> = {'chatgpt.com':'chatgpt', chatgpt:'chatgpt', 'claude.ai':'claude', claude:'claude', 'perplexity.ai':'perplexity', perplexity:'perplexity'};
  if (source) return known[source] ?? 'other';
  try {
    const url = new URL(referrer), host = url.hostname.toLowerCase();
    const is = (domain: string) => host === domain || host.endsWith(`.${domain}`);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'unknown';
    if (is('chatgpt.com') || is('chat.openai.com')) return 'chatgpt';
    if (is('claude.ai')) return 'claude';
    if (is('perplexity.ai')) return 'perplexity';
    return 'other';
  } catch { return 'unknown'; }
}
