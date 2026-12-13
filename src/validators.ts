import { randomUUID } from "node:crypto";
import { z } from "zod";
import { sduiNodeSchema } from "./lib/sdui.js";
import type { ContentBlock } from "./types.js";

const optionalText = z.string().trim().min(1).optional();
const nullableText = z.string().trim().min(1).nullable().optional();

const youtubeUrl = z
  .string()
  .trim()
  .nullable()
  .optional()
  .refine(
    (value) =>
      !value || /^(https?:\/\/)?(www\.)?(youtube\.com|youtu\.be)\//i.test(value),
    { message: "Must be a YouTube URL" }
  );

export const blockTokenSchema = z.object({
  surface: z.string(),
  lemma: z.string(),
  reading: z.string().nullable().optional(),
  pos: z.string().optional(),
  posEn: z.string().nullable().optional(),
  colorType: z.string().optional(),
  color: z.string().optional(),
  inflectionEn: z.string().nullable().optional(),
  grammarEn: z.string().nullable().optional(),
  gloss: z.string().nullable().optional(),
  note: z.string().nullable().optional()
});

export const DEFAULT_CONTENT_LANGUAGE = "ja";

// Language the conversation is written in (ISO 639-1: "ja", "ko", ...). Not the
// same as `lang`, which picks the translation overlay locale.
export const contentLanguage = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z]{2}$/, "language must be an ISO 639-1 code, e.g. ja or ko");

// `?language=` on a single-language lookup: absent/empty means the default (ja).
export function contentLanguageQuery(value: unknown): string {
  if (value === undefined || value === "") return DEFAULT_CONTENT_LANGUAGE;
  return contentLanguage.parse(value);
}

export const blockSchema = z
  .object({
    id: z.string().trim().min(1).optional(),
    type: z.enum(["text", "image", "header", "dialogue"]),
    content: optionalText,
    translation: optionalText,
    url: z.string().trim().min(1).optional(),
    caption: optionalText,
    speaker: optionalText,
    notes: nullableText,
    tokens: z.array(blockTokenSchema).optional(),
    startTime: z.preprocess((value) => {
      if (value === "" || value === undefined) return undefined;
      if (value === null) return null;
      return value;
    }, z.coerce.number().nonnegative().nullable().optional())
  })
  .superRefine((block, ctx) => {
    if ((block.type === "text" || block.type === "header") && !block.content) {
      ctx.addIssue({
        code: "custom",
        message: "content is required for text and header blocks",
        path: ["content"]
      });
    }

    if (block.type === "image" && !block.url) {
      ctx.addIssue({
        code: "custom",
        message: "url is required for image blocks",
        path: ["url"]
      });
    }

    if (block.type === "dialogue") {
      if (!block.content) {
        ctx.addIssue({
          code: "custom",
          message: "content is required for dialogue blocks",
          path: ["content"]
        });
      }
      if (!block.speaker) {
        ctx.addIssue({
          code: "custom",
          message: "speaker is required for dialogue blocks",
          path: ["speaker"]
        });
      }
    }
  });

export const storyCreateSchema = z.object({
  id: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1),
  level: z.string().trim().min(1),
  translation: nullableText,
  coverUrl: nullableText,
  blocks: z.array(blockSchema).default([])
});

export const storyUpdateSchema = z
  .object({
    title: optionalText,
    level: optionalText,
    translation: nullableText,
    coverUrl: nullableText,
    blocks: z.array(blockSchema).optional()
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field is required"
  });

export const lyricCreateSchema = z.object({
  id: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1),
  artist: z.string().trim().min(1),
  level: nullableText,
  translation: nullableText,
  coverUrl: nullableText,
  youtubeUrl,
  blocks: z.array(blockSchema).default([])
});

export const lyricUpdateSchema = z
  .object({
    title: optionalText,
    artist: optionalText,
    level: nullableText,
    translation: nullableText,
    coverUrl: nullableText,
    youtubeUrl,
    blocks: z.array(blockSchema).optional()
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field is required"
  });

export const conversationCreateSchema = z.object({
  id: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1),
  topic: z.string().trim().min(1),
  language: contentLanguage.default(DEFAULT_CONTENT_LANGUAGE),
  level: nullableText,
  translation: nullableText,
  coverUrl: nullableText,
  blocks: z.array(blockSchema).default([])
});

export const conversationUpdateSchema = z
  .object({
    title: optionalText,
    topic: optionalText,
    language: contentLanguage.optional(),
    level: nullableText,
    translation: nullableText,
    coverUrl: nullableText,
    blocks: z.array(blockSchema).optional()
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field is required"
  });

export const topicSlug = z
  .string()
  .trim()
  .min(1)
  .regex(/^[a-z0-9]+(_[a-z0-9]+)*$/, "slug must be snake_case (lowercase letters, numbers, underscores)");

export const topicCreateSchema = z.object({
  slug: topicSlug,
  label: z.string().trim().min(1)
});

export const subtopicSlug = topicSlug;

export const subtopicCreateSchema = z.object({
  topicSlug: z.string().trim().min(1),
  slug: subtopicSlug,
  label: z.string().trim().min(1)
});

export function normalizeBlocks(
  blocks: z.infer<typeof blockSchema>[]
): ContentBlock[] {
  return blocks.map((block) => {
    const normalized: ContentBlock = {
      id: block.id ?? randomUUID(),
      type: block.type
    };

    if (block.content) normalized.content = block.content;
    if (block.translation) normalized.translation = block.translation;
    if (block.url) normalized.url = block.url;
    if (block.caption) normalized.caption = block.caption;
    if (block.speaker) normalized.speaker = block.speaker;
    if (block.notes) normalized.notes = block.notes;
    if (block.tokens?.length) normalized.tokens = block.tokens;
    if (block.startTime != null) normalized.startTime = block.startTime;

    return normalized;
  });
}

export const importSchema = z
  .object({
    stories: z.array(storyCreateSchema).default([]),
    lyrics: z.array(lyricCreateSchema).default([]),
    conversations: z.array(conversationCreateSchema).default([])
  })
  .refine(
    (value) => value.stories.length + value.lyrics.length + value.conversations.length > 0,
    { message: "Provide at least one story, lyric, or conversation" }
  );

export function normalizeImportPayload(body: unknown): unknown {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return body;
  }

  const record = body as Record<string, unknown>;
  if (
    Array.isArray(record.stories) ||
    Array.isArray(record.lyrics) ||
    Array.isArray(record.conversations)
  ) {
    return body;
  }

  if (typeof record.title === "string" && typeof record.artist === "string") {
    return { stories: [], lyrics: [record], conversations: [] };
  }

  if (typeof record.title === "string" && typeof record.topic === "string") {
    return { stories: [], lyrics: [], conversations: [record] };
  }

  if (typeof record.title === "string" && typeof record.level === "string") {
    return { stories: [record], lyrics: [], conversations: [] };
  }

  return body;
}

export const localeParam = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z]{2}(-[a-z]{2})?$/, "lang must look like a locale code, e.g. en or en-us");

const overlayText = z.string().trim().min(1).nullable().optional();

export const translationOverlaySchema = z
  .object({
    translation: overlayText,
    blocks: z
      .array(
        z.object({
          id: z.string().trim().min(1),
          translation: z.string().trim().min(1).nullable()
        })
      )
      .optional()
  })
  .refine(
    (value) => value.translation !== undefined || (value.blocks && value.blocks.length > 0),
    { message: "Provide translation and/or blocks" }
  );

export const wordTranslationOverlaySchema = z.object({
  translation: z.string().trim().min(1)
});

export function parseBlocks(value: unknown): ContentBlock[] {
  const parsed = z.array(blockSchema).safeParse(value);
  if (!parsed.success) {
    return [];
  }
  return normalizeBlocks(parsed.data);
}

// --- Manga ingest (desktop OCR client contract) ---
// Field names stay snake_case end-to-end for this sub-API: it is a fixed
// external contract shared with the desktop OCR client, not the rest of
// KanjiBE's camelCase JSON.

export const SUPPORTED_MANGA_SCHEMA_VERSIONS = ["1.0"] as const;

export const mangaBoxSchema = z.object({
  x: z.number().int().nonnegative(),
  y: z.number().int().nonnegative(),
  width: z.number().int().positive(),
  height: z.number().int().positive()
});

export const mangaMorphologyItemSchema = z.object({
  surface: z.string(),
  pos: z.string()
});

export const mangaDialogueIngestSchema = z.object({
  dialogue_box: mangaBoxSchema,
  full_text: z.string().trim().min(1),
  tokens: z.array(z.string()).default([]),
  furigana: z.string().default(""),
  morphology: z.array(mangaMorphologyItemSchema).default([])
});

export const mangaPageIngestSchema = z.object({
  page_index: z.number().int().nonnegative(),
  image_url: z.string().trim().min(1),
  image_checksum: z.string().trim().min(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  dialogues: z.array(mangaDialogueIngestSchema).default([])
});

export const mangaIngestSchema = z.object({
  schema_version: z
    .string()
    .refine((value) => (SUPPORTED_MANGA_SCHEMA_VERSIONS as readonly string[]).includes(value), {
      message: `Unsupported schema_version. Supported: ${SUPPORTED_MANGA_SCHEMA_VERSIONS.join(", ")}`
    }),
  volume_id: z.string().uuid(),
  title: z.string().trim().min(1),
  volume_number: z.string().trim().min(1).optional(),
  total_pages: z.number().int().positive().optional(),
  cover_url: z.string().trim().min(1).optional(),
  pages: z.array(mangaPageIngestSchema).min(1)
});

export const mangaVolumePatchSchema = z
  .object({
    title: z.string().trim().min(1).optional(),
    volume_number: z.string().trim().min(1).nullable().optional(),
    cover_url: z.string().trim().min(1).nullable().optional()
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field is required"
  });

export const mangaDialoguePatchSchema = z
  .object({
    dialogue_box: mangaBoxSchema.optional(),
    full_text: z.string().trim().min(1).optional(),
    tokens: z.array(z.string()).optional(),
    furigana: z.string().optional(),
    morphology: z.array(mangaMorphologyItemSchema).optional()
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field is required"
  });

export function stripChecksumPrefix(value: string): string {
  return value.trim().toLowerCase().replace(/^sha256:/, "");
}

// --- Vocabulary ingest (mirrors the manga contract above: pages of an
// image with positioned text boxes, but for vocabulary entries rather
// than dialogue) ---

export const SUPPORTED_VOCABULARY_SCHEMA_VERSIONS = ["1.0"] as const;

export const vocabularyBoxSchema = z.object({
  x: z.number().int().nonnegative(),
  y: z.number().int().nonnegative(),
  width: z.number().int().positive(),
  height: z.number().int().positive()
});

export const vocabularyMorphologyItemSchema = z.object({
  surface: z.string(),
  pos: z.string()
});

export const vocabularyEntryIngestSchema = z.object({
  entry_box: vocabularyBoxSchema,
  full_text: z.string().trim().min(1),
  tokens: z.array(z.string()).default([]),
  furigana: z.string().default(""),
  morphology: z.array(vocabularyMorphologyItemSchema).default([])
});

export const vocabularyPageIngestSchema = z.object({
  page_index: z.number().int().nonnegative(),
  image_url: z.string().trim().min(1),
  image_checksum: z.string().trim().min(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  entries: z.array(vocabularyEntryIngestSchema).default([])
});

// Optional second form of the same word (e.g. causative/shieki vs. plain).
// All three sub-fields are required together — there's no "partially filled"
// variant, so no extra refine is needed on the schemas below.
export const vocabularyWordVariantSchema = z.object({
  term: z.string().trim().min(1),
  furigana: z.string().trim().min(1),
  label: z.string().trim().min(1)
});

export const vocabularyWordIngestSchema = z.object({
  term: z.string().trim().min(1),
  furigana: z.string().default(""),
  translation: z.string().trim().min(1),
  variant: vocabularyWordVariantSchema.optional()
});

// Append-only: adds to the end of an existing list-type set's words, unlike
// /ingest which always fully replaces them.
export const vocabularyWordsAppendSchema = z.object({
  words: z.array(vocabularyWordIngestSchema).min(1).max(200)
});

const vocabularyIngestSchemaVersion = z
  .string()
  .refine((value) => (SUPPORTED_VOCABULARY_SCHEMA_VERSIONS as readonly string[]).includes(value), {
    message: `Unsupported schema_version. Supported: ${SUPPORTED_VOCABULARY_SCHEMA_VERSIONS.join(", ")}`
  });

const vocabularyIngestCommon = {
  schema_version: vocabularyIngestSchemaVersion,
  language: contentLanguage.default(DEFAULT_CONTENT_LANGUAGE),
  topic: z.string().trim().min(1),
  subtopic: z.string().trim().min(1),
  title: z.string().trim().min(1),
  cover_url: z.string().trim().min(1).optional()
};

export const vocabularyImageIngestSchema = z.object({
  ...vocabularyIngestCommon,
  content_type: z.literal("image"),
  pages: z.array(vocabularyPageIngestSchema).min(1)
});

export const vocabularyListIngestSchema = z.object({
  ...vocabularyIngestCommon,
  content_type: z.literal("list"),
  words: z.array(vocabularyWordIngestSchema).min(1)
});

export const vocabularyIngestSchema = z.discriminatedUnion("content_type", [
  vocabularyImageIngestSchema,
  vocabularyListIngestSchema
]);

export const vocabularySetPatchSchema = z
  .object({
    title: z.string().trim().min(1).optional(),
    cover_url: z.string().trim().min(1).nullable().optional(),
    // SDUI layout override. `null` clears it, reverting to the computed heuristic.
    layout: sduiNodeSchema.nullable().optional()
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field is required"
  });

export const vocabularyWordPatchSchema = z
  .object({
    term: z.string().trim().min(1).optional(),
    furigana: z.string().optional(),
    translation: z.string().trim().min(1).optional(),
    // null clears an existing variant, an object sets/replaces it, omitted leaves it untouched.
    variant: vocabularyWordVariantSchema.nullable().optional()
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field is required"
  });

export const vocabularyEntryPatchSchema = z
  .object({
    entry_box: vocabularyBoxSchema.optional(),
    full_text: z.string().trim().min(1).optional(),
    tokens: z.array(z.string()).optional(),
    furigana: z.string().optional(),
    morphology: z.array(vocabularyMorphologyItemSchema).optional()
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field is required"
  });

// --- Example sentences (attached to a registered topic/subtopic) ---

export const exampleSentenceInputSchema = z.object({
  id: z.string().trim().min(1).optional(),
  text: z.string().trim().min(1),
  furigana: z.string().trim().min(1),
  translation: z.string().trim().min(1),
  notes: z.string().trim().min(1).nullable().optional()
});

export const exampleSentencesBulkSchema = z.object({
  sentences: z.array(exampleSentenceInputSchema).max(200)
});

export const exampleSentenceGenerateSchema = z.object({
  text: z.string().trim().min(1),
  provider: z.enum(["gemini", "xai"]).optional(),
  model: z.string().trim().min(1).optional()
});

export const PENDING_IMAGE_STATUSES = ["pending", "processing", "done", "failed"] as const;

// Multipart fields arrive as strings, hence the coercion on page.
export const pendingImageCreateSchema = z.object({
  volume_id: z.string().trim().min(1),
  page: z.preprocess(
    (value) => (value === undefined || value === "" ? undefined : Number(value)),
    z.number().int().nonnegative().optional()
  ),
  image_checksum: z.string().trim().min(1).optional()
});

export const pendingImagePatchSchema = z
  .object({
    status: z.enum(PENDING_IMAGE_STATUSES).optional(),
    page_index: z.number().int().nonnegative().optional(),
    error: z.string().trim().min(1).nullable().optional()
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field is required"
  });

export const mangaVolumeCreateSchema = z.object({
  title: z.string().trim().min(1),
  volume_number: z.string().trim().min(1).optional()
});
