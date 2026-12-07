/** Web and Worker must use the same deployment-scoped queue name. */
export function readJobQueueName(environment: Readonly<Record<string, string | undefined>>): string {
  const name = environment.JOB_QUEUE_NAME ?? 'sushua-document';
  if (!/^[a-z0-9][a-z0-9-]{2,79}$/.test(name)) throw new Error('invalid_job_queue_name');
  return name;
}
