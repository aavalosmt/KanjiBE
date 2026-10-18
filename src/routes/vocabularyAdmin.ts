import { Router } from "express";
import multer from "multer";
import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import {
  paginatedVocabularyWords,
  toVocabularyEntry,
  toVocabularyPage,
  toVocabularySet,
  toVocabularySetSummary,
  toVocabularyWord
} from "../lib/vocabularySerialize.js";
import { listExampleSentences } from "../lib/exampleSentenceSerialize.js";
import {
  ADMIN_AUTH,
  infoHandler,
  TOKENIZATION_CLIENT_SUPPLIED,
  TOKENIZATION_CLIENT_SUPPLIED_IMAGE_ONLY
} from "../lib/endpointInfo.js";
import { VOCABULARY_IMAGE_MIME_TYPES, storeVocabularyImage } from "../lib/vocabularyStorage.js";
import { unknownSubtopicMessage, unknownTopicMessage } from "../lib/taxonomy.js";
import { parsePagination } from "../lib/pagination.js";
import {
  deleteEntityTranslations,
  fetchTranslationOverlay,
  LEGACY_LANG,
  normalizeLang,
  upsertTranslationOverlay
} from "../lib/translations.js";
import { requireAdmin } from "../middleware/adminAuth.js";
import {
  contentLanguageQuery,
  DEFAULT_CONTENT_LANGUAGE,
  localeParam,
  vocabularyEntryPatchSchema,
  vocabularyIngestSchema,
  vocabularySetPatchSchema,
  vocabularyWordPatchSchema,
  vocabularyWordsAppendSchema,
  wordTranslationOverlaySchema,
  stripChecksumPrefix
} from "../validators.js";

export const vocabularyAdminRouter = Router();

// Registered before requireAdmin below so /info stays public even though the
// endpoints it documents require admin auth — it only describes usage.
vocabularyAdminRouter.get(
  "/info",
  infoHandler({
    method: "GET",
    path: "/api/admin/vocabulary",
    description:
      "Lista resúmenes de sets de vocabulario (vista admin, sin filtro por topic; todos los idiomas salvo que se pase language). Todas las rutas /:topic/:subtopic de admin aceptan ?language= (default ja) para elegir el set de ese idioma.",
    auth: ADMIN_AUTH,
    query: {
      page: "opcional, default 1",
      limit: "opcional, default 20, máx 100",
      language: "opcional — filtra por idioma del contenido (ja, ko…)"
    },
    example_request: "GET /api/admin/vocabulary?page=1&limit=20",
    response_example: {
      data: [{ id: "set_1", topic: "body", subtopic: "fingers", content_type: "list", title: "Fingers", item_count: 12 }],
      pagination: { page: 1, limit: 20, total: 7 }
    },
    create: {
      method: "POST",
      path: "/api/admin/vocabulary/ingest",
      description:
        'Crea o reemplaza (upsert por language+topic+subtopic; language default ja) un set de vocabulario completo. content_type: "list" es un array plano de palabras; content_type: "image" son páginas con cajas posicionadas (requiere subir la imagen antes con POST /api/admin/vocabulary/upload-image y pasar su image_url). topic/subtopic deben ser slugs ya registrados. Detalle completo en docs/vocabulary-ingest.md.',
      auth: ADMIN_AUTH,
      body_example: {
        schema_version: "1.0",
        language: "ja",
        topic: "body",
        subtopic: "fingers",
        title: "Fingers",
        content_type: "list",
        words: [
          { term: "指", furigana: "[指](furigana:ゆび)", translation: "finger" },
          { term: "親指", furigana: "[親指](furigana:おや.ゆび)", translation: "thumb" }
        ]
      }
    }
  })
);

vocabularyAdminRouter.get(
  "/:topic/:subtopic/info",
  infoHandler({
    method: "GET",
    path: "/api/admin/vocabulary/:topic/:subtopic",
    description: "Detalle de set de vocabulario (vista admin, mismo shape que GET /api/vocabulary/:topic/:subtopic).",
    auth: ADMIN_AUTH,
    params: { topic: "requerido", subtopic: "requerido" },
    query: { lang: "opcional — locale para la traducción overlay de words, default es" },
    example_request: "GET /api/admin/vocabulary/body/fingers?lang=es",
    response_example: {
      id: "set_1",
      topic: "body",
      subtopic: "fingers",
      content_type: "list",
      title: "Fingers",
      pages: [],
      words: [{ word_index: 0, term: "指", furigana: "[指](furigana:ゆび)", translation: "finger" }],
      example_sentences: [],
      layout: { type: "grid" }
    },
    tokenization: TOKENIZATION_CLIENT_SUPPLIED_IMAGE_ONLY
  })
);

vocabularyAdminRouter.get(
  "/:topic/:subtopic/words/info",
  infoHandler({
    method: "GET",
    path: "/api/admin/vocabulary/:topic/:subtopic/words",
    description: "Palabras paginadas de un set (vista admin, idéntico a GET /api/vocabulary/:topic/:subtopic/words).",
    auth: ADMIN_AUTH,
    params: { topic: "requerido", subtopic: "requerido" },
    query: {
      page: "opcional, default 1",
      limit: "opcional, default 20, máx 100",
      lang: "opcional — locale para la traducción overlay, default es"
    },
    example_request: "GET /api/admin/vocabulary/body/fingers/words?page=1&limit=20&lang=es",
    response_example: {
      data: [{ word_index: 0, term: "指", furigana: "[指](furigana:ゆび)", translation: "finger" }],
      pagination: { page: 1, limit: 20, total: 12 }
    }
  })
);

vocabularyAdminRouter.get(
  "/:topic/:subtopic/pages/:pageIndex/info",
  infoHandler({
    method: "GET",
    path: "/api/admin/vocabulary/:topic/:subtopic/pages/:pageIndex",
    description: "Devuelve el detalle de una página de un set content_type: image (imagen + entries) para editarla.",
    auth: ADMIN_AUTH,
    params: { topic: "requerido", subtopic: "requerido", pageIndex: "requerido — índice de página, entero desde 0" },
    example_request: "GET /api/admin/vocabulary/body/general/pages/0",
    response_example: {
      page_index: 0,
      image_url: "https://.../p000.webp",
      image_checksum: "sha256:...",
      width: 1600,
      height: 2400,
      entries: [{ entry_index: 0, entry_box: { x: 0, y: 0, width: 0, height: 0 }, full_text: "頭", tokens: ["頭"], furigana: "[頭](furigana:あたま)", morphology: [{ surface: "頭", pos: "noun" }] }]
    },
    tokenization: TOKENIZATION_CLIENT_SUPPLIED
  })
);

vocabularyAdminRouter.use(requireAdmin);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 30 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!VOCABULARY_IMAGE_MIME_TYPES.has(file.mimetype)) {
      cb(new Error("Only image uploads are allowed"));
      return;
    }
    cb(null, true);
  }
});

vocabularyAdminRouter.post("/upload-image", upload.single("image"), async (req, res) => {
  const file = req.file;
  const declaredChecksum = typeof req.body?.image_checksum === "string" ? req.body.image_checksum : undefined;

  if (!file || !declaredChecksum) {
    res.status(400).json({ error: "image and image_checksum are required" });
    return;
  }

  const stored = await storeVocabularyImage(file.buffer, file.mimetype);
  if (stripChecksumPrefix(declaredChecksum) !== stored.checksum) {
    res.status(400).json({ error: "image_checksum does not match uploaded file" });
    return;
  }

  res.json({ image_url: stored.url, already_existed: stored.alreadyExisted });
});

vocabularyAdminRouter.post("/ingest", async (req, res) => {
  const payload = vocabularyIngestSchema.parse(req.body);

  const topicError = await unknownTopicMessage(payload.topic);
  if (topicError) {
    res.status(400).json({ error: topicError });
    return;
  }
  const subtopicError = await unknownSubtopicMessage(payload.topic, payload.subtopic);
  if (subtopicError) {
    res.status(400).json({ error: subtopicError });
    return;
  }

  const setKey = {
    language_topic_subtopic: {
      language: payload.language,
      topic: payload.topic,
      subtopic: payload.subtopic
    }
  };
  const existingSet = await prisma.vocabularySet.findUnique({ where: setKey });

  await prisma.$transaction(async (tx) => {
    const set = await tx.vocabularySet.upsert({
      where: setKey,
      create: {
        language: payload.language,
        topic: payload.topic,
        subtopic: payload.subtopic,
        contentType: payload.content_type,
        title: payload.title,
        coverUrl: payload.cover_url ?? null
      },
      update: {
        contentType: payload.content_type,
        title: payload.title,
        coverUrl: payload.cover_url ?? null
      }
    });

    if (payload.content_type === "image") {
      // Switching an existing set from "list" to "image": drop the now-irrelevant words
      // (and any English/etc. overlays layered on top of them).
      const droppedWords = await tx.vocabularyWord.findMany({
        where: { setId: set.id },
        select: { id: true }
      });
      await tx.vocabularyWord.deleteMany({ where: { setId: set.id } });
      if (droppedWords.length) {
        await tx.translation.deleteMany({
          where: { entityType: "vocabularyWord", entityId: { in: droppedWords.map((w) => w.id) } }
        });
      }

      for (const page of payload.pages) {
        const imageChecksum = stripChecksumPrefix(page.image_checksum);
        const existingPage = await tx.vocabularyPage.findUnique({
          where: { setId_pageIndex: { setId: set.id, pageIndex: page.page_index } }
        });

        const pageRow = await tx.vocabularyPage.upsert({
          where: { setId_pageIndex: { setId: set.id, pageIndex: page.page_index } },
          create: {
            setId: set.id,
            pageIndex: page.page_index,
            imageUrl: page.image_url,
            imageChecksum,
            width: page.width,
            height: page.height
          },
          update: {
            imageUrl: page.image_url,
            imageChecksum,
            width: page.width,
            height: page.height
          }
        });

        if (existingPage) {
          await tx.vocabularyEntry.deleteMany({ where: { pageId: pageRow.id } });
        }

        if (page.entries.length) {
          await tx.vocabularyEntry.createMany({
            data: page.entries.map((entry, index) => ({
              pageId: pageRow.id,
              entryIndex: index,
              boxX: entry.entry_box.x,
              boxY: entry.entry_box.y,
              boxWidth: entry.entry_box.width,
              boxHeight: entry.entry_box.height,
              fullText: entry.full_text,
              tokens: JSON.stringify(entry.tokens),
              furigana: entry.furigana,
              morphology: JSON.stringify(entry.morphology)
            }))
          });
        }
      }
    } else {
      // Switching an existing set from "image" to "list": drop the now-irrelevant pages
      // (cascades to their entries).
      await tx.vocabularyPage.deleteMany({ where: { setId: set.id } });

      // Words are fully replaced (new ids) on every ingest, so any overlays on the old
      // ids would otherwise be orphaned.
      const droppedWords = await tx.vocabularyWord.findMany({
        where: { setId: set.id },
        select: { id: true }
      });
      await tx.vocabularyWord.deleteMany({ where: { setId: set.id } });
      if (droppedWords.length) {
        await tx.translation.deleteMany({
          where: { entityType: "vocabularyWord", entityId: { in: droppedWords.map((w) => w.id) } }
        });
      }
      await tx.vocabularyWord.createMany({
        data: payload.words.map((word, index) => ({
          setId: set.id,
          wordIndex: index,
          term: word.term,
          furigana: word.furigana,
          translation: word.translation,
          variantTerm: word.variant?.term ?? null,
          variantFurigana: word.variant?.furigana ?? null,
          variantLabel: word.variant?.label ?? null
        }))
      });
    }
  });

  res.json({
    language: payload.language,
    topic: payload.topic,
    subtopic: payload.subtopic,
    created: !existingSet,
    item_count: payload.content_type === "image" ? payload.pages.length : payload.words.length
  });
});

vocabularyAdminRouter.get("/", async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query);
  // Admin view lists every language unless one is asked for.
  const where = req.query.language ? { language: contentLanguageQuery(req.query.language) } : {};

  const [rows, total] = await Promise.all([
    prisma.vocabularySet.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
      include: { _count: { select: { pages: true, words: true } } }
    }),
    prisma.vocabularySet.count({ where })
  ]);

  res.json({
    data: rows.map(toVocabularySetSummary),
    pagination: { page, limit, total }
  });
});

async function findSet(language: string, topic: string, subtopic: string) {
  return prisma.vocabularySet.findUnique({
    where: { language_topic_subtopic: { language, topic, subtopic } },
    include: {
      pages: {
        orderBy: { pageIndex: "asc" },
        include: { entries: { orderBy: { entryIndex: "asc" } } }
      },
      words: { orderBy: { wordIndex: "asc" } }
    }
  });
}

vocabularyAdminRouter.get("/:topic/:subtopic", async (req, res) => {
  const lang = normalizeLang(req.query.lang);
  const language = contentLanguageQuery(req.query.language);
  const set = await findSet(language, req.params.topic, req.params.subtopic);

  if (!set) {
    res.status(404).json({ error: "Vocabulary set not found" });
    return;
  }

  const [overlay, exampleSentences] = await Promise.all([
    fetchTranslationOverlay(
      "vocabularyWord",
      set.words.map((word) => word.id),
      lang
    ),
    language === DEFAULT_CONTENT_LANGUAGE
      ? listExampleSentences(req.params.topic, req.params.subtopic, lang)
      : Promise.resolve([])
  ]);
  res.json(toVocabularySet(set, lang, overlay, exampleSentences));
});

vocabularyAdminRouter.patch("/:topic/:subtopic", async (req, res) => {
  const payload = vocabularySetPatchSchema.parse(req.body);
  const language = contentLanguageQuery(req.query.language);

  try {
    // undefined = field omitted, leave untouched; null = clear the override
    // (revert to the computed heuristic); an object = store the override.
    const layout =
      payload.layout === undefined
        ? undefined
        : payload.layout === null
          ? null
          : JSON.stringify(payload.layout);

    await prisma.vocabularySet.update({
      where: {
        language_topic_subtopic: { language, topic: req.params.topic, subtopic: req.params.subtopic }
      },
      data: {
        title: payload.title,
        coverUrl: payload.cover_url,
        layout
      }
    });
    const set = await findSet(language, req.params.topic, req.params.subtopic);
    const exampleSentences =
      language === DEFAULT_CONTENT_LANGUAGE
        ? await listExampleSentences(req.params.topic, req.params.subtopic, LEGACY_LANG)
        : [];
    res.json(toVocabularySet(set!, LEGACY_LANG, undefined, exampleSentences));
  } catch (error) {
    if (isNotFound(error)) {
      res.status(404).json({ error: "Vocabulary set not found" });
      return;
    }
    throw error;
  }
});

// Append-only: adds to the end of an existing list-type set's words, leaving
// existing ones (and their translation overlays) untouched. Unlike /ingest,
// which always fully replaces the words array.
vocabularyAdminRouter.post("/:topic/:subtopic/words", async (req, res) => {
  const { topic, subtopic } = req.params;
  const payload = vocabularyWordsAppendSchema.parse(req.body);
  const language = contentLanguageQuery(req.query.language);

  const set = await prisma.vocabularySet.findUnique({
    where: { language_topic_subtopic: { language, topic, subtopic } }
  });
  if (!set) {
    res.status(404).json({ error: "Vocabulary set not found" });
    return;
  }
  if (set.contentType !== "list") {
    res.status(400).json({
      error: `This set is content_type: "${set.contentType}" and has no words to append to`
    });
    return;
  }

  // Use the current max index, not the word count: deletes can leave gaps,
  // and colliding with the (setId, wordIndex) unique constraint must be avoided.
  const { _max } = await prisma.vocabularyWord.aggregate({
    where: { setId: set.id },
    _max: { wordIndex: true }
  });
  const startIndex = (_max.wordIndex ?? -1) + 1;

  const created = await prisma.$transaction(
    payload.words.map((word, offset) =>
      prisma.vocabularyWord.create({
        data: {
          setId: set.id,
          wordIndex: startIndex + offset,
          term: word.term,
          furigana: word.furigana,
          translation: word.translation,
          variantTerm: word.variant?.term ?? null,
          variantFurigana: word.variant?.furigana ?? null,
          variantLabel: word.variant?.label ?? null
        }
      })
    )
  );

  const total = await prisma.vocabularyWord.count({ where: { setId: set.id } });
  res.status(201).json({ data: created.map((word) => toVocabularyWord(word)), item_count: total });
});

vocabularyAdminRouter.get("/:topic/:subtopic/words", async (req, res) => {
  const result = await paginatedVocabularyWords(
    contentLanguageQuery(req.query.language),
    req.params.topic,
    req.params.subtopic,
    req.query
  );
  if (!result) {
    res.status(404).json({ error: "Vocabulary set not found" });
    return;
  }
  res.json(result);
});

async function findPage(language: string, topic: string, subtopic: string, pageIndex: number) {
  const set = await prisma.vocabularySet.findUnique({
    where: { language_topic_subtopic: { language, topic, subtopic } }
  });
  if (!set) return null;
  return prisma.vocabularyPage.findUnique({
    where: { setId_pageIndex: { setId: set.id, pageIndex } },
    include: { entries: { orderBy: { entryIndex: "asc" } } }
  });
}

vocabularyAdminRouter.get("/:topic/:subtopic/pages/:pageIndex", async (req, res) => {
  const pageIndex = Number(req.params.pageIndex);
  const page = await findPage(
    contentLanguageQuery(req.query.language),
    req.params.topic,
    req.params.subtopic,
    pageIndex
  );

  if (!page) {
    res.status(404).json({ error: "Page not found" });
    return;
  }

  res.json(toVocabularyPage(page));
});

vocabularyAdminRouter.patch(
  "/:topic/:subtopic/pages/:pageIndex/entries/:entryIndex",
  async (req, res) => {
    const pageIndex = Number(req.params.pageIndex);
    const entryIndex = Number(req.params.entryIndex);
    const payload = vocabularyEntryPatchSchema.parse(req.body);

    const page = await findPage(
    contentLanguageQuery(req.query.language),
    req.params.topic,
    req.params.subtopic,
    pageIndex
  );
    if (!page) {
      res.status(404).json({ error: "Page not found" });
      return;
    }

    try {
      const entry = await prisma.vocabularyEntry.update({
        where: { pageId_entryIndex: { pageId: page.id, entryIndex } },
        data: {
          boxX: payload.entry_box?.x,
          boxY: payload.entry_box?.y,
          boxWidth: payload.entry_box?.width,
          boxHeight: payload.entry_box?.height,
          fullText: payload.full_text,
          tokens: payload.tokens ? JSON.stringify(payload.tokens) : undefined,
          furigana: payload.furigana,
          morphology: payload.morphology ? JSON.stringify(payload.morphology) : undefined
        }
      });
      res.json(toVocabularyEntry(entry));
    } catch (error) {
      if (isNotFound(error)) {
        res.status(404).json({ error: "Entry not found" });
        return;
      }
      throw error;
    }
  }
);

vocabularyAdminRouter.put(
  "/:topic/:subtopic/pages/:pageIndex/image",
  upload.single("image"),
  async (req, res) => {
    const pageIndex = Number(req.params.pageIndex);
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: "image is required" });
      return;
    }

    const page = await findPage(
      contentLanguageQuery(req.query.language),
      String(req.params.topic),
      String(req.params.subtopic),
      pageIndex
    );
    if (!page) {
      res.status(404).json({ error: "Page not found" });
      return;
    }

    const width = req.body?.width ? Number(req.body.width) : undefined;
    const height = req.body?.height ? Number(req.body.height) : undefined;
    const stored = await storeVocabularyImage(file.buffer, file.mimetype);

    const updated = await prisma.vocabularyPage.update({
      where: { id: page.id },
      data: {
        imageUrl: stored.url,
        imageChecksum: stored.checksum,
        width: Number.isFinite(width) ? width : undefined,
        height: Number.isFinite(height) ? height : undefined
      },
      include: { entries: { orderBy: { entryIndex: "asc" } } }
    });

    res.json(toVocabularyPage(updated));
  }
);

vocabularyAdminRouter.delete("/:topic/:subtopic/pages/:pageIndex", async (req, res) => {
  const pageIndex = Number(req.params.pageIndex);
  const page = await findPage(
    contentLanguageQuery(req.query.language),
    req.params.topic,
    req.params.subtopic,
    pageIndex
  );
  if (!page) {
    res.status(404).json({ error: "Page not found" });
    return;
  }

  await prisma.vocabularyPage.delete({ where: { id: page.id } });
  res.status(204).send();
});

async function findWord(language: string, topic: string, subtopic: string, wordIndex: number) {
  const set = await prisma.vocabularySet.findUnique({
    where: { language_topic_subtopic: { language, topic, subtopic } }
  });
  if (!set) return null;
  return prisma.vocabularyWord.findUnique({
    where: { setId_wordIndex: { setId: set.id, wordIndex } }
  });
}

vocabularyAdminRouter.patch("/:topic/:subtopic/words/:wordIndex", async (req, res) => {
  const wordIndex = Number(req.params.wordIndex);
  const payload = vocabularyWordPatchSchema.parse(req.body);

  const word = await findWord(
    contentLanguageQuery(req.query.language),
    req.params.topic,
    req.params.subtopic,
    wordIndex
  );
  if (!word) {
    res.status(404).json({ error: "Word not found" });
    return;
  }

  // undefined = field omitted, leave untouched; null = clear the variant;
  // an object = set/replace it (same three-way convention as the SDUI layout override).
  const variantFields =
    payload.variant === undefined
      ? {}
      : payload.variant === null
        ? { variantTerm: null, variantFurigana: null, variantLabel: null }
        : {
            variantTerm: payload.variant.term,
            variantFurigana: payload.variant.furigana,
            variantLabel: payload.variant.label
          };

  const updated = await prisma.vocabularyWord.update({
    where: { id: word.id },
    data: {
      term: payload.term,
      furigana: payload.furigana,
      translation: payload.translation,
      ...variantFields
    }
  });
  res.json(toVocabularyWord(updated));
});

vocabularyAdminRouter.put(
  "/:topic/:subtopic/words/:wordIndex/translations/:lang",
  async (req, res) => {
    const lang = localeParam.parse(req.params.lang);
    if (lang === LEGACY_LANG) {
      res.status(400).json({
        error: `Use PATCH /:topic/:subtopic/words/:wordIndex to edit the original (${LEGACY_LANG}) translation`
      });
      return;
    }

    const wordIndex = Number(req.params.wordIndex);
    const payload = wordTranslationOverlaySchema.parse(req.body);

    const word = await findWord(
    contentLanguageQuery(req.query.language),
    req.params.topic,
    req.params.subtopic,
    wordIndex
  );
    if (!word) {
      res.status(404).json({ error: "Word not found" });
      return;
    }

    await upsertTranslationOverlay({
      entityType: "vocabularyWord",
      entityId: word.id,
      lang,
      translation: payload.translation
    });
    res.status(204).send();
  }
);

vocabularyAdminRouter.delete("/:topic/:subtopic/words/:wordIndex", async (req, res) => {
  const wordIndex = Number(req.params.wordIndex);
  const word = await findWord(
    contentLanguageQuery(req.query.language),
    req.params.topic,
    req.params.subtopic,
    wordIndex
  );
  if (!word) {
    res.status(404).json({ error: "Word not found" });
    return;
  }

  await prisma.$transaction([
    deleteEntityTranslations("vocabularyWord", word.id),
    prisma.vocabularyWord.delete({ where: { id: word.id } })
  ]);
  res.status(204).send();
});

function isNotFound(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025";
}
