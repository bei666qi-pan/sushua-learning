type Environment = Readonly<Record<string, string | undefined>>;

function iosAppID(env: Environment) {
  const team = env.SUSHUA_IOS_TEAM_ID?.trim(), bundle = env.SUSHUA_IOS_BUNDLE_ID?.trim();
  return team && /^[A-Z0-9]{10}$/.test(team) && bundle && /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(bundle) ? `${team}.${bundle}` : undefined;
}

/** The association must not guess the Apple team, app identifier or QQ callback path. */
export function qqAppleAssociation(env: Environment) {
  const appID = iosAppID(env), path = env.SUSHUA_QQ_UNIVERSAL_PATH?.trim();
  if (!appID || !path || !/^\/(?:[A-Za-z0-9_-]+\/)+$/.test(path)) return null;
  return { applinks: { apps: [], details: [{ appID, paths: [`${path}*`] }] } };
}

export function iosDriveAuthorizationEnabled(env: Environment) {
  if (env.SUSHUA_DRIVE_IOS_AUTH !== 'true' || !iosAppID(env)) return false;
  try { const origin = new URL(env.APP_URL ?? ''); return origin.protocol === 'https:' && !origin.port && !origin.username && !origin.password; }
  catch { return false; }
}

export function iosAppleAssociation(env: Environment) {
  const qq = qqAppleAssociation(env);
  return iosDriveAuthorizationEnabled(env) ? {...qq, webcredentials: {apps: [iosAppID(env)!]}} : qq;
}
