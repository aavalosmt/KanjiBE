import { Router, type Request, type Response } from "express";
import multer from "multer";
import { Prisma, type PendingImage as PendingImageRow } from "@prisma/client";
import { prisma } from "../db.js";
import { ADMIN_AUTH, infoHandler } from "../lib/endpointInfo.js";
import { MANGA_IMAGE_MIME_TYPES, storeMangaImage } from "../lib/mangaStorage.js";
import { asString, parsePagination } from "../lib/pagination.js";
import { limitUploadRate, requireAdmin, requireUploader } from "../middleware/adminAuth.js";
import {
  PENDING_IMAGE_STATUSES,
  pendingImageCreateSchema,
  pendingImagePatchSchema,
  stripChecksumPrefix
} from "../validators.js";

const UPLOADER_AUTH =
  "Header X-Upload-Key: <UPLOAD_API_KEY> o Authorization: Bearer <UPLOAD_API_KEY>. La X-Admin-Key también sirve.";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 30 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!MANGA_IMAGE_MIME_TYPES.has(file.mimetype)) {
      cb(new Error("Only image uploads are allowed"));
      return;
    }
    cb(null, true);
  }
});

const PENDING_IMAGE_EXAMPLE = {
  id: "5d0c8a51-6f1e-4c55-a0d4-2f3c9b8e7a10",
  volume_id: "9f9a4e2e-9f4a-4b7a-9f9a-4e2e9f4a4b7a",
  requested_page: null,
  page_index: 12,
  image_url: "https://.../uploads/<uuid>.jpg",
  image_checksum: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a1",
  status: "pending",
  error: null,
  created_at: "2026-12-13T10:00:00.000Z",
  updated_at: "2026-12-13T10:00:00.000Z"
};

function toPendingImage(row: PendingImageRow) {
  return {
    id: row.id,
    volume_id: row.volumeId,
    requested_page: row.requestedPage,
    page_index: row.pageIndex,
    image_url: row.imageUrl,
    image_checksum: row.imageChecksum,
    status: row.status,
    error: row.error,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString()
  };
}

function isNotFound(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025";
}

async function listPendingImages(req: Request, res: Response) {
  const { page, limit, skip } = parsePagination(req.query);
  const status = asString(req.query.status);
  const volumeId = asString(req.query.volume_id);

  if (status && !(PENDING_IMAGE_STATUSES as readonly string[]).includes(status)) {
    res.status(400).json({ error: `status must be one of: ${PENDING_IMAGE_STATUSES.join(", ")}` });
    return;
  }

  const where = { ...(status ? { status } : {}), ...(volumeId ? { volumeId } : {}) };
  const [rows, total] = await Promise.all([
    prisma.pendingImage.findMany({ where, skip, take: limit, orderBy: { createdAt: "asc" } }),
    prisma.pendingImage.count({ where })
  ]);

  res.json({ data: rows.map(toPendingImage), pagination: { page, limit, total } });
}

async function getPendingImage(req: Request, res: Response) {
  const row = await prisma.pendingImage.findUnique({ where: { id: String(req.params.id) } });
  if (!row) {
    res.status(404).json({ error: "Pending image not found" });
    return;
  }
  res.json(toPendingImage(row));
}

// --- App side: POST /api/pending-images -------------------------------------

export const pendingImagesRouter = Router();

// Read-only views for the app, so it can show what it uploaded and how far the
// desktop got. Same data as the admin routes; the upload key cannot change it.
pendingImagesRouter.get(
  "/info",
  infoHandler({
    method: "GET",
    path: "/api/pending-images",
    description:
      "La app consulta el estado de lo que subió a la cola. Mismos datos y orden (llegada, created_at ascendente) que GET /api/admin/pending-images, pero con la clave de subida; no permite cambiar nada.",
    auth: UPLOADER_AUTH,
    query: {
      volume_id: "opcional — filtra por tomo",
      status: `opcional — ${PENDING_IMAGE_STATUSES.join(" | ")}`,
      page: "opcional, default 1",
      limit: "opcional, default 20, máx 100"
    },
    example_request: "GET /api/pending-images?volume_id=9f9a4e2e-9f4a-4b7a-9f9a-4e2e9f4a4b7a",
    response_example: { data: [PENDING_IMAGE_EXAMPLE], pagination: { page: 1, limit: 20, total: 1 } }
  })
);

pendingImagesRouter.get(
  "/:id/info",
  infoHandler({
    method: "GET",
    path: "/api/pending-images/:id",
    description: "La app consulta una pendiente que subió.",
    auth: UPLOADER_AUTH,
    params: { id: "requerido — id que devolvió POST /api/pending-images" },
    example_request: "GET /api/pending-images/5d0c8a51-6f1e-4c55-a0d4-2f3c9b8e7a10",
    response_example: PENDING_IMAGE_EXAMPLE
  })
);

pendingImagesRouter.get("/", requireUploader, listPendingImages);
pendingImagesRouter.get("/:id", requireUploader, getPendingImage);

pendingImagesRouter.post("/", requireUploader, limitUploadRate, upload.single("image"), async (req, res) => {
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: "image is required" });
    return;
  }
  const payload = pendingImageCreateSchema.parse(req.body ?? {});

  const volume = await prisma.mangaVolume.findUnique({ where: { id: payload.volume_id } });
  if (!volume) {
    res.status(404).json({ error: "Manga volume not found" });
    return;
  }

  const stored = await storeMangaImage(file.buffer, file.mimetype);
  if (payload.image_checksum && stripChecksumPrefix(payload.image_checksum) !== stored.checksum) {
    res.status(400).json({ error: "image_checksum does not match uploaded file" });
    return;
  }

  // Reading the taken pages and inserting happen in one transaction so two
  // uploads to the same volume cannot both claim the same next free page.
  const result = await prisma.$transaction(async (tx) => {
    // The same picture sent twice to a volume while it is still waiting is a
    // retry or a double tap, not a new page: hand back the queued one.
    const duplicate = await tx.pendingImage.findFirst({
      where: {
        volumeId: volume.id,
        imageChecksum: stored.checksum,
        status: { in: ["pending", "processing"] }
      }
    });
    if (duplicate) {
      return { duplicate };
    }

    const [lastPage, lastPending] = await Promise.all([
      tx.mangaPage.findFirst({ where: { volumeId: volume.id }, orderBy: { pageIndex: "desc" } }),
      tx.pendingImage.findFirst({ where: { volumeId: volume.id }, orderBy: { pageIndex: "desc" } })
    ]);

    if (payload.page !== undefined) {
      const clash = await tx.pendingImage.findFirst({
        where: {
          volumeId: volume.id,
          pageIndex: payload.page,
          status: { in: ["pending", "processing"] }
        }
      });
      if (clash) {
        return { conflict: clash };
      }
    }

    const nextFree = Math.max(lastPage?.pageIndex ?? -1, lastPending?.pageIndex ?? -1) + 1;
    const created = await tx.pendingImage.create({
      data: {
        volumeId: volume.id,
        requestedPage: payload.page ?? null,
        pageIndex: payload.page ?? nextFree,
        imageUrl: stored.url,
        imageChecksum: stored.checksum
      }
    });
    return { created };
  });

  if ("duplicate" in result && result.duplicate) {
    res.status(200).json({ ...toPendingImage(result.duplicate), already_queued: true });
    return;
  }

  if ("conflict" in result && result.conflict) {
    res.status(409).json({
      error: "Another pending image already targets this page",
      pending_image_id: result.conflict.id
    });
    return;
  }

  res.status(201).json({ ...toPendingImage(result.created!), already_queued: false });
});

// --- Desktop side: /api/admin/pending-images --------------------------------

export const pendingImagesAdminRouter = Router();

// Registered before requireAdmin so /info stays public, like the other admin routers.
pendingImagesAdminRouter.get(
  "/info",
  infoHandler({
    method: "GET",
    path: "/api/admin/pending-images",
    description:
      "Lista la cola de imágenes que la app subió a un tomo y esperan que el desktop las procese. Ordenada por llegada (created_at ascendente). page_index ya viene resuelto: el page que mandó la app, o el siguiente libre del tomo al momento de subir. Detalle en docs/pending-images.md.",
    auth: ADMIN_AUTH,
    query: {
      status: `opcional — ${PENDING_IMAGE_STATUSES.join(" | ")}`,
      volume_id: "opcional — filtra por tomo",
      page: "opcional, default 1",
      limit: "opcional, default 20, máx 100"
    },
    example_request: "GET /api/admin/pending-images?status=pending&page=1&limit=20",
    response_example: { data: [PENDING_IMAGE_EXAMPLE], pagination: { page: 1, limit: 20, total: 1 } },
    create: {
      method: "POST",
      path: "/api/pending-images",
      description:
        "La app sube una imagen a la cola (multipart: image, volume_id, page opcional, image_checksum opcional). Responde 201 con el registro (already_queued: false); 200 con la pendiente existente (already_queued: true) si la misma imagen ya está en cola para ese tomo; 404 si el tomo no existe; 409 si otra pendiente activa ya apunta a ese page; 429 si la clave de subida pasa el límite por minuto.",
      auth: UPLOADER_AUTH,
      body_example: { image: "<archivo>", volume_id: "9f9a4e2e-9f4a-4b7a-9f9a-4e2e9f4a4b7a", page: "12" }
    }
  })
);

pendingImagesAdminRouter.get(
  "/:id/info",
  infoHandler({
    method: "GET",
    path: "/api/admin/pending-images/:id",
    description: "Devuelve una imagen pendiente.",
    auth: ADMIN_AUTH,
    params: { id: "requerido — id de la pendiente" },
    example_request: "GET /api/admin/pending-images/5d0c8a51-6f1e-4c55-a0d4-2f3c9b8e7a10",
    response_example: PENDING_IMAGE_EXAMPLE
  })
);

pendingImagesAdminRouter.use(requireAdmin);

pendingImagesAdminRouter.get("/", listPendingImages);
pendingImagesAdminRouter.get("/:id", getPendingImage);

pendingImagesAdminRouter.patch("/:id", async (req, res) => {
  const payload = pendingImagePatchSchema.parse(req.body);
  try {
    const row = await prisma.pendingImage.update({
      where: { id: req.params.id },
      data: {
        status: payload.status,
        pageIndex: payload.page_index,
        error: payload.error
      }
    });
    res.json(toPendingImage(row));
  } catch (error) {
    if (isNotFound(error)) {
      res.status(404).json({ error: "Pending image not found" });
      return;
    }
    throw error;
  }
});

pendingImagesAdminRouter.delete("/:id", async (req, res) => {
  try {
    await prisma.pendingImage.delete({ where: { id: req.params.id } });
    res.status(204).send();
  } catch (error) {
    if (isNotFound(error)) {
      res.status(404).json({ error: "Pending image not found" });
      return;
    }
    throw error;
  }
});
