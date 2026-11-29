/**
 * Cache a provisioning report until it succeeds.
 *
 * A failed probe is almost always temporary from the user's point of view: they may install
 * the VC++ runtime, drop the ONNX file in place, or fix pythonPath and ask again. Caching the
 * failure forever leaves the current process permanently broken until DSH restarts, so only
 * ok:true reports stay cached. Concurrent callers share the same in-flight promise.
 */
export interface ProvisionReport {
  readonly ok: boolean;
}

export function cacheUntilOk<T extends ProvisionReport>(load: () => Promise<T>): () => Promise<T> {
  let cached: Promise<T> | undefined;
  return () => {
    if (cached !== undefined) return cached;
    let pending: Promise<T>;
    pending = load().then(
      (report) => {
        if (!report.ok && cached === pending) cached = undefined;
        return report;
      },
      (error: unknown) => {
        if (cached === pending) cached = undefined;
        throw error;
      },
    );
    cached = pending;
    return pending;
  };
}
