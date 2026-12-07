-- Keep the original upload manifest unchanged; derive playback duration from
-- encoded audio rather than the browser's wall-clock recording timer.
ALTER TABLE classroom_records ADD COLUMN audio_duration_ms integer CHECK(audio_duration_ms>0 AND audio_duration_ms<=14401000);
