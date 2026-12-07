import type {MetadataRoute} from 'next';
import {publicOrigin} from '@/features/discovery/seo';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {userAgent: '*', disallow: ['/api/', '/admin/']},
      {userAgent: 'GPTBot', disallow: '/'},
      {userAgent: 'ClaudeBot', disallow: '/'},
      {userAgent: '__usage_ai-training', disallow: '/'},
    ],
    sitemap: `${publicOrigin()}/sitemap.xml`,
  };
}
