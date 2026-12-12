/**
 * Converts uploaded videos one at a time, so the site stays responsive.
 * `convert(video)` does the real work and resolves { videoFile, durationSeconds }.
 */
export function createConversionQueue({ catalogue, convert, log = console.log }) {
  const waiting = [];
  let current = null; // promise of the running job loop, or null when idle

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
        const result = await convert(video);
        catalogue.markReady(id, result);
        log(`Video ${id} is ready.`);
      } catch (err) {
        log(`Video ${id} failed: ${err.message || err}`);
        try { catalogue.markFailed(id, err.message || String(err)); } catch { /* database unavailable; it is retried after a restart */ }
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
    get length() {
      return waiting.length + (current ? 1 : 0);
    },
  };
}
