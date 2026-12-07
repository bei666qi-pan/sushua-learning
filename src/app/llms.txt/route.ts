import {locales} from '@/i18n/locale';
import {brandForLocale} from '@/i18n/brand';
import {productPages} from '@/features/discovery/seo';

export function GET() {
  const sections = locales.map(locale => `## ${brandForLocale(locale).name} (${locale})\n\n${productPages(locale).map(page => `- [${page.title}](${page.url}): ${page.description}`).join('\n')}`);
  return new Response(`# 速刷 / StudySwoop\n\n> An AI learning space for course materials, class notes, practice, and review.\n\n${sections.join('\n\n')}\n`, {headers: {'content-type': 'text/plain; charset=utf-8'}});
}
