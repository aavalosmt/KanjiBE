import { randomUUID } from "node:crypto";
import { Router } from "express";
import { prisma } from "../db.js";
import { ADMIN_AUTH, infoHandler, PUBLIC_AUTH, TOKENIZATION_CLIENT_SUPPLIED } from "../lib/endpointInfo.js";
import { toMangaVolume, toMangaVolumeSummary } from "../lib/mangaSerialize.js";
import { parsePagination } from "../lib/pagination.js";
import { limitUploadRate, requireUploader } from "../middleware/adminAuth.js";
import { mangaVolumeCreateSchema } from "../validators.js";

export const mangaRouter = Router();

mangaRouter.get(
  "/info",
  infoHandler({
    method: "GET",
    path: "/api/manga",
    description: "Lista resúmenes de volúmenes de manga, paginado.",
    auth: PUBLIC_AUTH,
    query: { page: "opcional, default 1", limit: "opcional, default 20, máx 100" },
    example_request: "GET /api/manga?page=1&limit=20",
    response_example: {
      data: [
        {
          id: "vol_1",
          title: "...",
          volume_number: 1,
          total_pages: 180,
          cover_url: null,
          page_count: 12,
          created_at: "2026-01-01T00:00:00.000Z",
          updated_at: "2026-01-01T00:00:00.000Z"
        }
      ],
      pagination: { page: 1, limit: 20, total: 3 }
    },
    create: {
      method: "POST",
      path: "/api/admin/manga/ingest",
      description:
        "Crea o reemplaza (upsert por volume_id) un tomo completo con sus páginas y diálogos. Sube cada imagen de página antes con POST /api/admin/manga/upload-image y usa su image_url/image_checksum aquí. Detalle completo en docs/manga-ingest.md.",
      auth: ADMIN_AUTH,
      body_example: {
        schema_version: "1.0",
        volume_id: "9f9a4e2e-9f4a-4b7a-9f9a-4e2e9f4a4b7a",
        title: "...",
        volume_number: "1",
        total_pages: 180,
        cover_url: "https://.../cover.webp",
        pages: [
          {
            page_index: 0,
            image_url: "https://.../p000.webp",
            image_checksum: "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a1",
            width: 1600,
            height: 2400,
            dialogues: [
              {
                dialogue_box: { x: 120, y: 340, width: 220, height: 90 },
                full_text: "頭",
                tokens: ["頭"],
                furigana: "[頭](furigana:あたま)",
                morphology: [{ surface: "頭", pos: "noun" }]
              }
            ]
          }
        ]
      }
    }
  })
);

mangaRouter.get("/", async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query);

  const [rows, total] = await Promise.all([
    prisma.mangaVolume.findMany({
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
      include: { _count: { select: { pages: true } } }
    }),
    prisma.mangaVolume.count()
  ]);

  res.json({
    data: rows.map(toMangaVolumeSummary),
    pagination: { page, limit, total }
  });
});

// The app creates an empty volume so it can queue pages into it right away
// (POST /api/pending-images). Pages arrive later through the desktop's ingest,
// which upserts by this same id. See docs/pending-images.md.
mangaRouter.post("/", requireUploader, limitUploadRate, async (req, res) => {
  const payload = mangaVolumeCreateSchema.parse(req.body ?? {});
  const volumeNumber = payload.volume_number ?? null;

  // A double tap or a retry should not leave two volumes with the same name.
  const existing = await prisma.mangaVolume.findFirst({
    where: { title: payload.title, volumeNumber },
    include: { _count: { select: { pages: true } } }
  });
  if (existing) {
    res.status(200).json({ ...toMangaVolumeSummary(existing), already_existed: true });
    return;
  }

  const created = await prisma.mangaVolume.create({
    data: { id: randomUUID(), title: payload.title, volumeNumber },
    include: { _count: { select: { pages: true } } }
  });
  res.status(201).json({ ...toMangaVolumeSummary(created), already_existed: false });
});

mangaRouter.get(
  "/:id/info",
  infoHandler({
    method: "GET",
    path: "/api/manga/:id",
    description: "Devuelve un volumen de manga completo, con sus páginas y diálogos posicionados.",
    auth: PUBLIC_AUTH,
    params: { id: "requerido — id del volumen" },
    example_request: "GET /api/manga/vol_1",
    response_example: {
      id: "vol_1",
      title: "...",
      volume_number: 1,
      total_pages: 180,
      cover_url: null,
      page_count: 1,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
      pages: [
        {
          page_index: 0,
          image_url: "https://.../p000.webp",
          image_checksum: "sha256:...",
          width: 1600,
          height: 2400,
          dialogues: [{ dialogue_index: 0, dialogue_box: { x: 0, y: 0, width: 0, height: 0 }, full_text: "頭", tokens: ["頭"], furigana: "[頭](furigana:あたま)", morphology: [{ surface: "頭", pos: "noun" }] }]
        }
      ]
    },
    tokenization: TOKENIZATION_CLIENT_SUPPLIED
  })
);

mangaRouter.get("/:id", async (req, res) => {
  const volume = await prisma.mangaVolume.findUnique({
    where: { id: req.params.id },
    include: {
      pages: {
        orderBy: { pageIndex: "asc" },
        include: { dialogues: { orderBy: { dialogueIndex: "asc" } } }
      }
    }
  });

  if (!volume) {
    res.status(404).json({ error: "Manga volume not found" });
    return;
  }

  res.json(toMangaVolume(volume));
});
