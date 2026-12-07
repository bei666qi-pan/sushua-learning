import {createHash} from 'node:crypto';
import {S3Client,type S3ClientConfig} from '@aws-sdk/client-s3';

/** Keep XML management requests compatible with S3 services requiring Content-MD5. */
export function createS3Client(config: S3ClientConfig) {
  const client = new S3Client({...config, requestChecksumCalculation: 'WHEN_REQUIRED'});
  client.middlewareStack.add(next => async args => {
    const request = args.request as {body?: unknown; headers: Record<string, string>};
    if (typeof request.body === 'string' && request.body.startsWith('<') && !request.headers['content-md5']) {
      request.headers['content-md5'] = createHash('md5').update(request.body).digest('base64');
    }
    return next(args);
  }, {step: 'build', name: 's3XmlContentMd5', priority: 'high'});
  return client;
}
