/** Lifecycle of a video: uploaded → converting → ready (or failed). */
export const VideoStatus = Object.freeze({
  uploaded: 'uploaded',
  converting: 'converting',
  ready: 'ready',
  failed: 'failed',
});

/** The video catalogue: what videos exist and which are ready to watch. */
export function createCatalogue(db) {
  const insertStmt = db.prepare(`
    INSERT INTO videos (title, description, language, status, original_file, video_file, thumbnail_file, duration_seconds, created_at)
    VALUES (:title, :description, :language, :status, :originalFile, :videoFile, :thumbnailFile, :durationSeconds, :createdAt)`);
  // "Ready" means watchable: the status says so and the converted file exists.
  const watchable = `status = '${VideoStatus.ready}' AND video_file IS NOT NULL`;
  const findReadyStmt = db.prepare(`SELECT * FROM videos WHERE id = ? AND ${watchable}`);
  const findStmt = db.prepare('SELECT * FROM videos WHERE id = ?');
  const listAllStmt = db.prepare('SELECT * FROM videos ORDER BY created_at DESC, id DESC');
  const listUnfinishedStmt = db.prepare(`SELECT * FROM videos WHERE status IN ('${VideoStatus.uploaded}', '${VideoStatus.converting}') ORDER BY created_at, id`);
  const setStatusStmt = db.prepare('UPDATE videos SET status = ?, error = NULL WHERE id = ?');
  const setReadyStmt = db.prepare(`UPDATE videos SET status = '${VideoStatus.ready}', video_file = ?, duration_seconds = ?, error = NULL WHERE id = ?`);
  const setFailedStmt = db.prepare(`UPDATE videos SET status = '${VideoStatus.failed}', error = ? WHERE id = ?`);
  const updateStmt = db.prepare('UPDATE videos SET title = ?, description = ?, language = ? WHERE id = ?');
  const deleteStmt = db.prepare('DELETE FROM videos WHERE id = ?');
  const listReadyStmt = db.prepare(`SELECT * FROM videos WHERE ${watchable} ORDER BY created_at DESC, id DESC`);

  return {
    addVideo(video) {
      const result = insertStmt.run({
        title: video.title,
        description: video.description ?? '',
        language: video.language ?? 'en',
        status: video.status,
        originalFile: video.originalFile ?? null,
        videoFile: video.videoFile ?? null,
        thumbnailFile: video.thumbnailFile ?? null,
        durationSeconds: video.durationSeconds ?? null,
        createdAt: video.createdAt ?? new Date().toISOString(),
      });
      return Number(result.lastInsertRowid);
    },
    findReady(id) {
      const row = findReadyStmt.get(id);
      return row ? toVideo(row) : null;
    },
    listReady() {
      return listReadyStmt.all().map(toVideo);
    },
    /** Any video, whatever its status (admin use). */
    find(id) {
      const row = findStmt.get(id);
      return row ? toVideo(row) : null;
    },
    listAll() {
      return listAllStmt.all().map(toVideo);
    },
    /** Videos waiting for or interrupted during conversion, oldest first. */
    listUnfinished() {
      return listUnfinishedStmt.all().map(toVideo);
    },
    markConverting(id) {
      setStatusStmt.run(VideoStatus.converting, id);
    },
    markReady(id, { videoFile, durationSeconds }) {
      setReadyStmt.run(videoFile, durationSeconds ?? null, id);
    },
    markFailed(id, message) {
      setFailedStmt.run(String(message).slice(0, 2000), id);
    },
    update(id, { title, description, language }) {
      updateStmt.run(title, description ?? '', language ?? 'en', id);
    },
    /** Forgets a video; returns it so the caller can delete its files, or null. */
    remove(id) {
      const video = this.find(id);
      if (video) deleteStmt.run(id);
      return video;
    },
  };
}

function toVideo(row) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    language: row.language,
    status: row.status,
    originalFile: row.original_file,
    videoFile: row.video_file,
    thumbnailFile: row.thumbnail_file,
    durationSeconds: row.duration_seconds,
    error: row.error,
    createdAt: row.created_at,
  };
}
