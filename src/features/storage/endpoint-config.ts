type Environment = Readonly<Record<string, string | undefined>>;

/** Explicit addressing supports hosted S3 services and local path-style stores. */
export function s3EndpointConfig(environment: Environment) {
  const endpoint = environment.S3_ENDPOINT?.trim();
  if (endpoint) {
    let url: URL;
    try { url = new URL(endpoint); } catch { throw new Error('invalid_storage_config:S3_ENDPOINT'); }
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('invalid_storage_config:S3_ENDPOINT');
  }
  const value = environment.S3_FORCE_PATH_STYLE?.trim().toLowerCase();
  if (value && value !== 'true' && value !== 'false') throw new Error('invalid_storage_config:S3_FORCE_PATH_STYLE');
  return {
    ...(endpoint ? { endpoint } : {}),
    ...(endpoint || value ? { forcePathStyle: value ? value === 'true' : !!endpoint } : {}),
  };
}
