type QueryClient = {query(sql: string): Promise<{rows: Array<{available?: boolean}>}>};

// Link imports are optional; databases predating that extension still process
// existing notes, recordings and chat jobs. Do not hide actual database errors.
export async function dispatchCourseLinksIfAvailable(client: QueryClient): Promise<void> {
  const result = await client.query("SELECT to_regprocedure('dispatch_course_links_v1()') IS NOT NULL AS available");
  if (result.rows[0]?.available) await client.query('SELECT dispatch_course_links_v1()');
}
