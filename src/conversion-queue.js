/**
 * Converts uploaded videos one at a time, so the site stays responsive.
 * `convert(video, onProgress)` does the real work, reports progress as a fraction
 * from 0 to 1, and resolves { videoFile, durationSeconds }.
 */
export function createConversionQueue({ catalogue, convert, log = console.log, now = Date.now }) {
  const waiting = [];
  let current = null; // promise of the running job loop, or null when idle
  const running = new Map(); // id -> { fraction, startedAt } of the job being converted

  function enqueue(id) {
    if (!waiting.includes(id)) waiting.push(id);
    start();
  }

  function start() {
    if (current) return;
    // When the loop ends, re-check: a job may have been added just as it finished.
    current = run().finally(() => { current = null; if (waiting.length) start(); });
  }

  async function run() {
    while (waiting.length) {
      const id = waiting.shift();
      try {
        const video = catalogue.find(id);
        if (!video) continue;
        catalogue.markConverting(id);
        log(`Converting video ${id} "${video.title}"...`);
        const job = { fraction: 0, startedAt: now() };
        running.set(id, job);
        const result = await convert(video, fraction => { job.fraction = Math.max(job.fraction, Math.min(1, fraction)); });
        catalogue.markReady(id, result);
        log(`Video ${id} is ready.`);
      } catch (err) {
        log(`Video ${id} failed: ${err.message || err}`);
        try { catalogue.markFailed(id, err.message || String(err)); } catch { /* database unavailable; it is retried after a restart */ }
      } finally {
        running.delete(id);
      }
    }
  }

  return {
    enqueue,
    /** Re-queues uploads that were waiting or mid-conversion when the server stopped. */
    resumeUnfinished() {
      for (const video of catalogue.listUnfinished()) enqueue(video.id);
    },
    /** Resolves once nothing is waiting or converting. */
    async idle() {
      while (current) await current;
    },
    /** Fraction (0 to 1) done of a video being converted right now, or null. */
    progressOf(id) {
      return running.get(id)?.fraction ?? null;
    },
    /** When the conversion of a video started (ms), or null if it is not converting. */
    startedAt(id) {
      return running.get(id)?.startedAt ?? null;
    },
    get length() {
      return waiting.length + (current ? 1 : 0);
    },
  };
}
