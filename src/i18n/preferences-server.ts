import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {requestPreferences, type LanguagePreferences} from './locale';

export async function readPreferences(request: Request) {
  const fallback = requestPreferences(request.headers,isFeatureEnabled('multilingual_web'));
  if (!isFeatureEnabled('workspace_library')) return {preferences: fallback, learnerId: null, hasSaved: false};
  const identity = await getCurrentIdentityServer().resolveExisting(request);
  if (!identity) return {preferences: fallback, learnerId: null, hasSaved: false};
  const saved = await getPostgresServerRuntime().withTenant(identity, async ({query}) => {
    const result = await query<{preferences: LanguagePreferences | null}>('SELECT read_language_preferences_v1() AS preferences');
    return result.rows[0]?.preferences;
  });
  return {preferences: saved ?? fallback, learnerId: identity.learnerId, hasSaved: !!saved};
}
