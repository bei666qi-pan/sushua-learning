import {cache} from 'react';
import {headers} from 'next/headers';
import {readPreferences} from './preferences-server';
import {requestPreferences} from './locale';
import {isFeatureEnabled} from '@/lib/feature-flags';

/** One preference lookup per server render, shared by metadata and the provider. */
export const getRequestPreferences = cache(async () => {
  const incoming = await headers();
  try { return await readPreferences(new Request(process.env.APP_URL ?? 'http://localhost', {headers: incoming})); }
  catch { return {preferences: requestPreferences(incoming,isFeatureEnabled('multilingual_web')), learnerId: null}; }
});
