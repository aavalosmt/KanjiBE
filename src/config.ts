import "dotenv/config";
import { databaseUrl } from "./dbUrl.js";

function numberEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) {
    return fallback;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export const config = {
  nodeEnv: process.env.NODE_ENV ?? "development",
  port: numberEnv("PORT", 3000),
  databaseUrl,
  adminApiKey: process.env.ADMIN_API_KEY ?? "",
  // Narrow key for the app: it can only add images to the pending queue.
  uploadApiKey: process.env.UPLOAD_API_KEY ?? "",
  // Uploads per minute allowed with UPLOAD_API_KEY (the admin key is not limited).
  uploadRateLimitPerMinute: numberEnv("UPLOAD_RATE_LIMIT_PER_MINUTE", 30),
  publicBaseUrl: (process.env.PUBLIC_BASE_URL ?? "http://localhost:3000").replace(
    /\/$/,
    ""
  ),
  corsOrigin: process.env.CORS_ORIGIN ?? "*",
  uploadDir: process.env.UPLOAD_DIR ?? "./uploads",
  geminiApiKey: process.env.GEMINI_API_KEY ?? "",
  geminiModel: process.env.GEMINI_MODEL ?? "gemini-3.5-flash",
  xaiApiKey: process.env.XAI_API_KEY ?? "",
  xaiModel: process.env.XAI_MODEL ?? "grok-4-fast",
  aiProvider: process.env.AI_PROVIDER ?? "gemini",
  defaultLang: process.env.DEFAULT_LANG ?? "en"
};

if (!config.adminApiKey && config.nodeEnv === "production") {
  console.warn(
    "ADMIN_API_KEY is not set. The API will start, but /admin writes will return 401."
  );
}

if (!process.env.PUBLIC_BASE_URL && config.nodeEnv === "production") {
  console.warn(
    `PUBLIC_BASE_URL is not set. Uploaded file URLs will be stored as ${config.publicBaseUrl}/uploads/... and will be broken for clients.`
  );
}
