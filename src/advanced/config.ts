/** Feature flags for the optional advanced features. Everything is off unless switched on in .env. */
const e = process.env;
const on = (v?: string) => /^(1|true|yes|on)$/i.test(v ?? "");
export const cfg = {
  get mediaArchive() { return on(e.MEDIA_ARCHIVE); },
  get storage() { return e.S3_BUCKET ? "s3" : "local"; },
  get aiKey() { return e.AI_API_KEY || ""; },
  get aiBase() { return (e.AI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, ""); },
  get aiModel() { return e.AI_MODEL || "gpt-4o-mini"; },
  get aiEnabled() { return on(e.AI_ENABLED) && !!this.aiKey; },
  get transcribe() { return on(e.TRANSCRIBE_ENABLED) && !!this.aiKey; },
  get transcribeModel() { return e.TRANSCRIBE_MODEL || "whisper-1"; },
  get ocr() { return on(e.OCR_ENABLED) && !!this.aiKey; },
  get ocrModel() { return e.OCR_MODEL || this.aiModel; },
  get metrics() { return on(e.METRICS_ENABLED); },
  get metricsToken() { return e.METRICS_TOKEN || ""; },
  get redisUrl() { return e.REDIS_URL || ""; },
  /** Any feature that needs inbound media to be processed in the background. */
  get enrich() { return this.mediaArchive || this.transcribe || this.ocr; },
};
