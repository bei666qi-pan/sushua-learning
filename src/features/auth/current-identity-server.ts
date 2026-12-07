import {createHash} from 'node:crypto';
import {getAuthEnergyPool} from '@/features/energy/auth-effects';
import {getSessionCookie} from 'better-auth/cookies';
import {isFeatureEnabled} from "@/lib/feature-flags";
import {createOptionalUserReader} from "./optional-user-reader";
import { getPostgresServerRuntime } from "@/db/postgres/server";
import { createCurrentIdentityResolver } from "./current-identity";
import { getAuthServer } from "./server";
import { getGuestSessionServer } from "./guest-server";
import { createLearnerResolutionService } from "./learner-resolution";

type CurrentIdentityServer = ReturnType<typeof createCurrentIdentityResolver>;
const globalIdentity = globalThis as typeof globalThis & { __sushuaCurrentIdentity?: CurrentIdentityServer };

export function getCurrentIdentityServer(): CurrentIdentityServer {
  if (globalIdentity.__sushuaCurrentIdentity) return globalIdentity.__sushuaCurrentIdentity;
  const identity = createCurrentIdentityResolver({
    readUser: createOptionalUserReader(isFeatureEnabled("guest_claim"), async (request) => {
      const session = await getAuthServer().api.getSession({ headers: request.headers });
      const sessionCookie=getSessionCookie(request.headers,{cookiePrefix:'sushua'});
      if(!session&&sessionCookie){const raw=sessionCookie.split('.')[0];if(/^[A-Za-z0-9_-]{16,256}$/.test(raw))await getAuthEnergyPool().query('SELECT assert_revoked_session_v1($1)',[createHash('sha256').update(raw).digest('hex')]);throw Error('authentication_required');}
      return session?.user ? { id: session.user.id } : null;
    }),
    learners: createLearnerResolutionService(getPostgresServerRuntime()),
    guests: getGuestSessionServer(),
  });
  globalIdentity.__sushuaCurrentIdentity = identity;
  return identity;
}
