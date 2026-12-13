import type { NextFunction, Request, Response } from "express";
import { config } from "../config.js";

export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const headerKey = req.header("x-admin-key");
  const bearer = req.header("authorization")?.replace(/^Bearer\s+/i, "");

  if (headerKey === config.adminApiKey || bearer === config.adminApiKey) {
    next();
    return;
  }

  res.status(401).json({ error: "Unauthorized" });
}

// Lets in the app's narrow upload key as well as the admin key. An empty key
// never matches, so leaving UPLOAD_API_KEY unset means admin key only.
export function requireUploader(req: Request, res: Response, next: NextFunction) {
  const headerKey = req.header("x-upload-key") ?? req.header("x-admin-key");
  const bearer = req.header("authorization")?.replace(/^Bearer\s+/i, "");
  const matches = (key: string) => key.length > 0 && (key === headerKey || key === bearer);

  if (matches(config.adminApiKey)) {
    res.locals.uploaderKind = "admin";
    next();
    return;
  }
  if (matches(config.uploadApiKey)) {
    res.locals.uploaderKind = "upload";
    next();
    return;
  }

  res.status(401).json({ error: "Unauthorized" });
}

// Fixed one-minute window, in memory. Only the app's upload key is limited:
// it is the one that can leak from a device, and there is a single app user,
// so counting per key is enough. Resets when the server restarts.
const WINDOW_MS = 60_000;
let uploadWindow = { startedAt: 0, count: 0 };

export function limitUploadRate(req: Request, res: Response, next: NextFunction) {
  if (res.locals.uploaderKind !== "upload") {
    next();
    return;
  }

  const now = Date.now();
  if (now - uploadWindow.startedAt >= WINDOW_MS) {
    uploadWindow = { startedAt: now, count: 0 };
  }

  if (uploadWindow.count >= config.uploadRateLimitPerMinute) {
    const retryAfter = Math.ceil((uploadWindow.startedAt + WINDOW_MS - now) / 1000);
    res.setHeader("Retry-After", String(retryAfter));
    res.status(429).json({ error: "Too many uploads, try again later", retry_after_seconds: retryAfter });
    return;
  }

  uploadWindow.count += 1;
  next();
}

export function resetUploadRateLimit() {
  uploadWindow = { startedAt: 0, count: 0 };
}
