/**
 * Waits for `work`, for `ms` at most, then fails with `reason`. For calls into a page: one that keeps
 * its thread busy for ever never answers them (S-017). What ends them is closing it, which is up to
 * the caller.
 */
export async function within<T>(ms: number, work: Promise<T>, reason: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(reason)), ms);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}
