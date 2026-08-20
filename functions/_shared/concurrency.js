export async function mapWithConcurrency(items, concurrency, worker) {
  const values = Array.from(items || []);
  if (!values.length) return [];
  const results = new Array(values.length);
  let next = 0;
  const limit = Math.max(1, Math.min(Number(concurrency) || 1, values.length));
  const runners = Array.from({ length: limit }, async () => {
    while (next < values.length) {
      const index = next;
      next += 1;
      results[index] = await worker(values[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}
