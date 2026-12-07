import type {MetadataRoute} from 'next';
import {getDb} from '@/lib/db';
import {discoverySitemap} from '@/features/discovery/sitemap';

export const dynamic = 'force-dynamic';
export default function sitemap(): MetadataRoute.Sitemap { return discoverySitemap(getDb()); }
