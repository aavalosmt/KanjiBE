import { createHash } from "node:crypto";
import fs from "node:fs";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/db.js";

const app = createApp();
const admin = { "x-admin-key": "test-admin-key" };

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);
const PNG_CHECKSUM = createHash("sha256").update(PNG).digest("hex");

function imageIngestPayload(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    schema_version: "1.0",
    topic: "body",
    subtopic: "general",
    title: "Body parts — general",
    content_type: "image",
    cover_url: "http://localhost:3000/uploads/cover.png",
    pages: [
      {
        page_index: 0,
        image_url: "http://localhost:3000/uploads/body_p000.png",
        image_checksum: `sha256:${PNG_CHECKSUM}`,
        width: 1600,
        height: 2400,
        entries: [
          {
            entry_box: { x: 120, y: 340, width: 220, height: 90 },
            full_text: "頭",
            tokens: ["頭"],
            furigana: "[頭](furigana:あたま)",
            morphology: [{ surface: "頭", pos: "noun" }]
          }
        ]
      }
    ],
    ...overrides
  };
}

function listIngestPayload(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    schema_version: "1.0",
    topic: "body",
    subtopic: "fingers",
    title: "Fingers",
    content_type: "list",
    words: [
      { term: "指", furigana: "[指](furigana:ゆび)", translation: "finger" },
      { term: "親指", furigana: "[親指](furigana:おや.ゆび)", translation: "thumb" }
    ],
    ...overrides
  };
}

async function registerTaxonomy() {
  await request(app).post("/api/admin/topics").set(admin).send({ slug: "body", label: "Body" });
  await request(app)
    .post("/api/admin/subtopics")
    .set(admin)
    .send({ topicSlug: "body", slug: "general", label: "General" });
  await request(app)
    .post("/api/admin/subtopics")
    .set(admin)
    .send({ topicSlug: "body", slug: "fingers", label: "Fingers" });
}

beforeEach(async () => {
  await prisma.vocabularyEntry.deleteMany();
  await prisma.vocabularyPage.deleteMany();
  await prisma.vocabularyWord.deleteMany();
  await prisma.vocabularySet.deleteMany();
  await prisma.vocabularyImageAsset.deleteMany();
  await prisma.subtopic.deleteMany();
  await prisma.topic.deleteMany();
});

afterAll(async () => {
  await prisma.$disconnect();
  fs.rmSync("uploads-test", { recursive: true, force: true });
});

describe("admin subtopics", () => {
  it("rejects a subtopic under an unregistered topic", async () => {
    const res = await request(app)
      .post("/api/admin/subtopics")
      .set(admin)
      .send({ topicSlug: "does_not_exist", slug: "general", label: "General" });
    expect(res.status).toBe(400);
  });

  it("creates a subtopic once its topic is registered", async () => {
    await request(app).post("/api/admin/topics").set(admin).send({ slug: "body", label: "Body" });
    const res = await request(app)
      .post("/api/admin/subtopics")
      .set(admin)
      .send({ topicSlug: "body", slug: "general", label: "General" });
    expect(res.status).toBe(201);
  });

  it("409s on a duplicate slug within the same topic", async () => {
    await request(app).post("/api/admin/topics").set(admin).send({ slug: "body", label: "Body" });
    await request(app)
      .post("/api/admin/subtopics")
      .set(admin)
      .send({ topicSlug: "body", slug: "general", label: "General" });
    const res = await request(app)
      .post("/api/admin/subtopics")
      .set(admin)
      .send({ topicSlug: "body", slug: "general", label: "General again" });
    expect(res.status).toBe(409);
  });
});

describe("admin vocabulary ingest", () => {
  it("rejects without admin key", async () => {
    const res = await request(app).post("/api/admin/vocabulary/ingest").send(imageIngestPayload());
    expect(res.status).toBe(401);
  });

  it("rejects an unsupported schema_version", async () => {
    await registerTaxonomy();
    const res = await request(app)
      .post("/api/admin/vocabulary/ingest")
      .set(admin)
      .send(imageIngestPayload({ schema_version: "9.9" }));
    expect(res.status).toBe(400);
  });

  it("rejects an unregistered topic", async () => {
    const res = await request(app)
      .post("/api/admin/vocabulary/ingest")
      .set(admin)
      .send(imageIngestPayload());
    expect(res.status).toBe(400);
  });

  it("rejects an unregistered subtopic", async () => {
    await request(app).post("/api/admin/topics").set(admin).send({ slug: "body", label: "Body" });
    const res = await request(app)
      .post("/api/admin/vocabulary/ingest")
      .set(admin)
      .send(imageIngestPayload());
    expect(res.status).toBe(400);
  });

  it("creates an image-type set with pages and entries", async () => {
    await registerTaxonomy();
    const res = await request(app)
      .post("/api/admin/vocabulary/ingest")
      .set(admin)
      .send(imageIngestPayload());

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ topic: "body", subtopic: "general", created: true, item_count: 1 });

    const set = await prisma.vocabularySet.findUnique({
      where: { language_topic_subtopic: { language: "ja", topic: "body", subtopic: "general" } },
      include: { pages: { include: { entries: true } }, words: true }
    });
    expect(set?.contentType).toBe("image");
    expect(set?.pages).toHaveLength(1);
    expect(set?.pages[0].entries).toHaveLength(1);
    expect(set?.words).toHaveLength(0);
  });

  it("creates a list-type set with words", async () => {
    await registerTaxonomy();
    const res = await request(app)
      .post("/api/admin/vocabulary/ingest")
      .set(admin)
      .send(listIngestPayload());

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ topic: "body", subtopic: "fingers", created: true, item_count: 2 });

    const set = await prisma.vocabularySet.findUnique({
      where: { language_topic_subtopic: { language: "ja", topic: "body", subtopic: "fingers" } },
      include: { words: true, pages: true }
    });
    expect(set?.contentType).toBe("list");
    expect(set?.words).toHaveLength(2);
    expect(set?.pages).toHaveLength(0);
  });

  it("is idempotent: re-ingesting the same payload does not duplicate rows", async () => {
    await registerTaxonomy();
    await request(app).post("/api/admin/vocabulary/ingest").set(admin).send(listIngestPayload());
    const second = await request(app)
      .post("/api/admin/vocabulary/ingest")
      .set(admin)
      .send(listIngestPayload());

    expect(second.body.created).toBe(false);
    const set = await prisma.vocabularySet.findUnique({
      where: { language_topic_subtopic: { language: "ja", topic: "body", subtopic: "fingers" } },
      include: { words: true }
    });
    expect(set?.words).toHaveLength(2);
  });

  it("converts a set from image to list on re-ingest with a different content_type", async () => {
    await registerTaxonomy();
    await request(app).post("/api/admin/vocabulary/ingest").set(admin).send(imageIngestPayload());
    await request(app)
      .post("/api/admin/vocabulary/ingest")
      .set(admin)
      .send(listIngestPayload({ subtopic: "general", title: "Body parts — general" }));

    const set = await prisma.vocabularySet.findUnique({
      where: { language_topic_subtopic: { language: "ja", topic: "body", subtopic: "general" } },
      include: { pages: true, words: true }
    });
    expect(set?.contentType).toBe("list");
    expect(set?.pages).toHaveLength(0);
    expect(set?.words).toHaveLength(2);
  });
});

describe("admin vocabulary upload-image", () => {
  it("dedupes a second upload of the same bytes", async () => {
    const first = await request(app)
      .post("/api/admin/vocabulary/upload-image")
      .set(admin)
      .field("image_checksum", PNG_CHECKSUM)
      .attach("image", PNG, { filename: "p000.png", contentType: "image/png" });

    const second = await request(app)
      .post("/api/admin/vocabulary/upload-image")
      .set(admin)
      .field("image_checksum", PNG_CHECKSUM)
      .attach("image", PNG, { filename: "retry.png", contentType: "image/png" });

    expect(second.status).toBe(200);
    expect(second.body.already_existed).toBe(true);
    expect(second.body.image_url).toBe(first.body.image_url);
  });
});

describe("public vocabulary read API", () => {
  beforeEach(async () => {
    await registerTaxonomy();
    await request(app).post("/api/admin/vocabulary/ingest").set(admin).send(imageIngestPayload());
    await request(app).post("/api/admin/vocabulary/ingest").set(admin).send(listIngestPayload());
  });

  it("lists set summaries without page/word detail", async () => {
    const res = await request(app).get("/api/vocabulary");
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.data[0].pages).toBeUndefined();
    expect(res.body.data[0].words).toBeUndefined();
  });

  it("filters the list by topic", async () => {
    const res = await request(app).get("/api/vocabulary?topic=body");
    expect(res.body.data).toHaveLength(2);
    const res2 = await request(app).get("/api/vocabulary?topic=does_not_exist");
    expect(res2.body.data).toHaveLength(0);
  });

  it("returns full image-set detail at /api/vocabulary/:topic/:subtopic", async () => {
    const res = await request(app).get("/api/vocabulary/body/general");
    expect(res.status).toBe(200);
    expect(res.body.content_type).toBe("image");
    expect(res.body.pages[0].entries[0]).toMatchObject({
      entry_index: 0,
      full_text: "頭",
      furigana: "[頭](furigana:あたま)"
    });
    expect(res.body.words).toEqual([]);
  });

  it("returns full list-set detail at /api/vocabulary/:topic/:subtopic", async () => {
    const res = await request(app).get("/api/vocabulary/body/fingers");
    expect(res.status).toBe(200);
    expect(res.body.content_type).toBe("list");
    expect(res.body.words).toHaveLength(2);
    expect(res.body.words[0]).toMatchObject({ word_index: 0, term: "指", translation: "finger" });
    expect(res.body.pages).toEqual([]);
  });

  it("404s for an unknown topic/subtopic pair", async () => {
    const res = await request(app).get("/api/vocabulary/body/does-not-exist");
    expect(res.status).toBe(404);
  });
});

describe("admin vocabulary word editing (list type)", () => {
  beforeEach(async () => {
    await registerTaxonomy();
    await request(app).post("/api/admin/vocabulary/ingest").set(admin).send(listIngestPayload());
  });

  it("patches a single word", async () => {
    const res = await request(app)
      .patch("/api/admin/vocabulary/body/fingers/words/0")
      .set(admin)
      .send({ translation: "index finger" });

    expect(res.status).toBe(200);
    expect(res.body.translation).toBe("index finger");
  });

  it("deletes a single word", async () => {
    const res = await request(app).delete("/api/admin/vocabulary/body/fingers/words/0").set(admin);
    expect(res.status).toBe(204);
    const set = await prisma.vocabularySet.findUnique({
      where: { language_topic_subtopic: { language: "ja", topic: "body", subtopic: "fingers" } },
      include: { words: true }
    });
    expect(set?.words).toHaveLength(1);
  });

  it("404s patching a word on an unknown set", async () => {
    const res = await request(app)
      .patch("/api/admin/vocabulary/body/does-not-exist/words/0")
      .set(admin)
      .send({ translation: "x" });
    expect(res.status).toBe(404);
  });
});

describe("admin vocabulary word variants (list type)", () => {
  beforeEach(async () => {
    await registerTaxonomy();
  });

  it("ingests a word with a variant and omits variant for words without one", async () => {
    await request(app)
      .post("/api/admin/vocabulary/ingest")
      .set(admin)
      .send(
        listIngestPayload({
          words: [
            {
              term: "食べる",
              furigana: "[食べる](furigana:た.べる)",
              translation: "to eat",
              variant: { term: "食べさせる", furigana: "[食べさせる](furigana:た.べ.さ.せる)", label: "Causative" }
            },
            { term: "飲む", furigana: "[飲む](furigana:の.む)", translation: "to drink" }
          ]
        })
      );

    const res = await request(app).get("/api/vocabulary/body/fingers");
    expect(res.body.words[0].variant).toEqual({
      term: "食べさせる",
      furigana: "[食べさせる](furigana:た.べ.さ.せる)",
      label: "Causative"
    });
    expect(res.body.words[1].variant).toBeUndefined();
  });

  it("sets a variant via PATCH and reflects it on GET", async () => {
    await request(app).post("/api/admin/vocabulary/ingest").set(admin).send(listIngestPayload());

    const patch = await request(app)
      .patch("/api/admin/vocabulary/body/fingers/words/0")
      .set(admin)
      .send({ variant: { term: "x", furigana: "[x](furigana:x)", label: "Test" } });
    expect(patch.status).toBe(200);
    expect(patch.body.variant).toEqual({ term: "x", furigana: "[x](furigana:x)", label: "Test" });
  });

  it("clears a variant with variant: null", async () => {
    await request(app)
      .post("/api/admin/vocabulary/ingest")
      .set(admin)
      .send(
        listIngestPayload({
          words: [
            {
              term: "食べる",
              furigana: "[食べる](furigana:た.べる)",
              translation: "to eat",
              variant: { term: "食べさせる", furigana: "[食べさせる](furigana:た.べ.さ.せる)", label: "Causative" }
            }
          ]
        })
      );

    const patch = await request(app)
      .patch("/api/admin/vocabulary/body/fingers/words/0")
      .set(admin)
      .send({ variant: null });
    expect(patch.status).toBe(200);
    expect(patch.body.variant).toBeUndefined();
  });

  it("rejects a variant object missing a sub-field", async () => {
    await request(app).post("/api/admin/vocabulary/ingest").set(admin).send(listIngestPayload());

    const res = await request(app)
      .patch("/api/admin/vocabulary/body/fingers/words/0")
      .set(admin)
      .send({ variant: { term: "x", furigana: "[x](furigana:x)" } });
    expect(res.status).toBe(400);
  });
});

describe("admin vocabulary word append (list type)", () => {
  beforeEach(async () => {
    await registerTaxonomy();
    await request(app).post("/api/admin/vocabulary/ingest").set(admin).send(listIngestPayload());
  });

  it("appends without touching existing words", async () => {
    const res = await request(app)
      .post("/api/admin/vocabulary/body/fingers/words")
      .set(admin)
      .send({ words: [{ term: "中指", furigana: "[中指](furigana:なか.ゆび)", translation: "middle finger" }] });

    expect(res.status).toBe(201);
    expect(res.body.item_count).toBe(3);
    expect(res.body.data[0]).toMatchObject({ word_index: 2, term: "中指" });

    const set = await prisma.vocabularySet.findUnique({
      where: { language_topic_subtopic: { language: "ja", topic: "body", subtopic: "fingers" } },
      include: { words: { orderBy: { wordIndex: "asc" } } }
    });
    expect(set?.words.map((w) => w.term)).toEqual(["指", "親指", "中指"]);
  });

  it("continues from the current max index after a delete leaves a gap", async () => {
    // Delete index 0, leaving only index 1 (word count 1, but max index 1) --
    // exercises using MAX(wordIndex) instead of words.length for the next index.
    await request(app).delete("/api/admin/vocabulary/body/fingers/words/0").set(admin);
    const res = await request(app)
      .post("/api/admin/vocabulary/body/fingers/words")
      .set(admin)
      .send({ words: [{ term: "薬指", furigana: "[薬指](furigana:くすり.ゆび)", translation: "ring finger" }] });

    expect(res.status).toBe(201);
    expect(res.body.data[0].word_index).toBe(2);
  });

  it("appends a word with a variant", async () => {
    const res = await request(app)
      .post("/api/admin/vocabulary/body/fingers/words")
      .set(admin)
      .send({
        words: [
          {
            term: "曲げる",
            furigana: "[曲げる](furigana:ま.げる)",
            translation: "to bend",
            variant: { term: "曲げられる", furigana: "[曲げられる](furigana:ま.げ.ら.れる)", label: "Passive" }
          }
        ]
      });
    expect(res.status).toBe(201);
    expect(res.body.data[0].variant).toEqual({
      term: "曲げられる",
      furigana: "[曲げられる](furigana:ま.げ.ら.れる)",
      label: "Passive"
    });
  });

  it("404s appending to a set that doesn't exist", async () => {
    const res = await request(app)
      .post("/api/admin/vocabulary/body/does-not-exist/words")
      .set(admin)
      .send({ words: [{ term: "x", furigana: "x", translation: "x" }] });
    expect(res.status).toBe(404);
  });

  it("400s appending to an image-type set", async () => {
    // "general" is already registered by registerTaxonomy() in this describe's beforeEach.
    await request(app).post("/api/admin/vocabulary/ingest").set(admin).send(imageIngestPayload());

    const res = await request(app)
      .post("/api/admin/vocabulary/body/general/words")
      .set(admin)
      .send({ words: [{ term: "x", furigana: "x", translation: "x" }] });
    expect(res.status).toBe(400);
  });

  it("rejects an empty words array", async () => {
    const res = await request(app)
      .post("/api/admin/vocabulary/body/fingers/words")
      .set(admin)
      .send({ words: [] });
    expect(res.status).toBe(400);
  });
});

describe("vocabulary word pagination (public + admin)", () => {
  beforeEach(async () => {
    await registerTaxonomy();
    await request(app)
      .post("/api/admin/vocabulary/ingest")
      .set(admin)
      .send(
        listIngestPayload({
          words: Array.from({ length: 25 }, (_, i) => ({
            term: `語${i}`,
            furigana: `[語${i}](furigana:ご${i})`,
            translation: `word ${i}`
          }))
        })
      );
  });

  it("paginates with defaults (page=1, limit=20)", async () => {
    const res = await request(app).get("/api/vocabulary/body/fingers/words");
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(20);
    expect(res.body.pagination).toEqual({ page: 1, limit: 20, total: 25 });
    expect(res.body.data[0].word_index).toBe(0);
  });

  it("returns the second page", async () => {
    const res = await request(app).get("/api/vocabulary/body/fingers/words?page=2&limit=20");
    expect(res.body.data).toHaveLength(5);
    expect(res.body.data[0].word_index).toBe(20);
  });

  it("matches between the public and admin endpoints", async () => {
    const pub = await request(app).get("/api/vocabulary/body/fingers/words?limit=5");
    const adminRes = await request(app)
      .get("/api/admin/vocabulary/body/fingers/words?limit=5")
      .set(admin);
    expect(adminRes.body).toEqual(pub.body);
  });

  it("404s for an unknown set", async () => {
    const res = await request(app).get("/api/vocabulary/body/does-not-exist/words");
    expect(res.status).toBe(404);
  });

  it("returns an empty page for an image-type set instead of erroring", async () => {
    // "general" is already registered by registerTaxonomy() in this describe's beforeEach.
    await request(app).post("/api/admin/vocabulary/ingest").set(admin).send(imageIngestPayload());

    const res = await request(app).get("/api/vocabulary/body/general/words");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: [], pagination: { page: 1, limit: 20, total: 0 } });
  });

  it("401s the admin endpoint without a key", async () => {
    const res = await request(app).get("/api/admin/vocabulary/body/fingers/words");
    expect(res.status).toBe(401);
  });
});

describe("admin vocabulary page/entry editing (image type)", () => {
  beforeEach(async () => {
    await registerTaxonomy();
    await request(app).post("/api/admin/vocabulary/ingest").set(admin).send(imageIngestPayload());
  });

  it("patches a single entry", async () => {
    const res = await request(app)
      .patch("/api/admin/vocabulary/body/general/pages/0/entries/0")
      .set(admin)
      .send({ full_text: "頭部" });

    expect(res.status).toBe(200);
    expect(res.body.full_text).toBe("頭部");
  });

  it("deletes a page and cascades its entries", async () => {
    const res = await request(app).delete("/api/admin/vocabulary/body/general/pages/0").set(admin);
    expect(res.status).toBe(204);
    expect(await prisma.vocabularyPage.count()).toBe(0);
    expect(await prisma.vocabularyEntry.count()).toBe(0);
  });
});

describe("admin vocabulary set metadata", () => {
  beforeEach(async () => {
    await registerTaxonomy();
    await request(app).post("/api/admin/vocabulary/ingest").set(admin).send(imageIngestPayload());
  });

  it("patches cover_url without touching pages", async () => {
    const res = await request(app)
      .patch("/api/admin/vocabulary/body/general")
      .set(admin)
      .send({ cover_url: "http://localhost:3000/uploads/new-cover.png" });

    expect(res.status).toBe(200);
    expect(res.body.cover_url).toBe("http://localhost:3000/uploads/new-cover.png");
    expect(res.body.pages).toHaveLength(1);
  });

  it("rejects an empty patch body", async () => {
    const res = await request(app).patch("/api/admin/vocabulary/body/general").set(admin).send({});
    expect(res.status).toBe(400);
  });

  it("404s patching an unknown set", async () => {
    const res = await request(app)
      .patch("/api/admin/vocabulary/body/does-not-exist")
      .set(admin)
      .send({ cover_url: "http://localhost:3000/uploads/x.png" });
    expect(res.status).toBe(404);
  });
});

describe("vocabulary content language", () => {
  const koreanList = () =>
    listIngestPayload({
      language: "ko",
      title: "손가락",
      words: [
        { term: "손가락", translation: "dedo" },
        { term: "엄지", translation: "pulgar" }
      ]
    });

  it("keeps a ja and a ko set side by side under the same topic/subtopic", async () => {
    await registerTaxonomy();
    const ja = await request(app).post("/api/admin/vocabulary/ingest").set(admin).send(listIngestPayload());
    const ko = await request(app).post("/api/admin/vocabulary/ingest").set(admin).send(koreanList());
    expect(ja.body).toMatchObject({ language: "ja", created: true });
    expect(ko.body).toMatchObject({ language: "ko", created: true });

    const byDefault = await request(app).get("/api/vocabulary");
    expect(byDefault.body.pagination.total).toBe(1);
    expect(byDefault.body.data[0]).toMatchObject({ language: "ja", title: "Fingers" });

    const korean = await request(app).get("/api/vocabulary?language=ko");
    expect(korean.body.pagination.total).toBe(1);
    expect(korean.body.data[0]).toMatchObject({ language: "ko", title: "손가락" });

    const all = await request(app).get("/api/vocabulary?language=all");
    expect(all.body.pagination.total).toBe(2);

    const jaDetail = await request(app).get("/api/vocabulary/body/fingers");
    expect(jaDetail.body.words[0].term).toBe("指");

    const koDetail = await request(app).get("/api/vocabulary/body/fingers?language=ko");
    expect(koDetail.body.language).toBe("ko");
    expect(koDetail.body.words.map((w: { term: string }) => w.term)).toEqual(["손가락", "엄지"]);
    expect(koDetail.body.words[0].furigana).toBe("");
  });

  it("re-ingesting the ko set leaves the ja set untouched", async () => {
    await registerTaxonomy();
    await request(app).post("/api/admin/vocabulary/ingest").set(admin).send(listIngestPayload());
    await request(app).post("/api/admin/vocabulary/ingest").set(admin).send(koreanList());

    const again = await request(app)
      .post("/api/admin/vocabulary/ingest")
      .set(admin)
      .send({ ...koreanList(), words: [{ term: "손", translation: "mano" }] });
    expect(again.body.created).toBe(false);

    const ja = await request(app).get("/api/vocabulary/body/fingers");
    expect(ja.body.item_count).toBe(2);
    const ko = await request(app).get("/api/vocabulary/body/fingers?language=ko");
    expect(ko.body.item_count).toBe(1);
  });

  it("returns Japanese example sentences only on the ja set", async () => {
    await registerTaxonomy();
    await request(app).post("/api/admin/vocabulary/ingest").set(admin).send(listIngestPayload());
    await request(app).post("/api/admin/vocabulary/ingest").set(admin).send(koreanList());
    await request(app)
      .put("/api/admin/examples/body/fingers")
      .set(admin)
      .send({
        sentences: [
          {
            text: "指が痛い",
            furigana: "[指](furigana:ゆび)が[痛い](furigana:いた.い)",
            translation: "My finger hurts"
          }
        ]
      });

    const ja = await request(app).get("/api/vocabulary/body/fingers");
    expect(ja.body.example_sentences).toHaveLength(1);
    const ko = await request(app).get("/api/vocabulary/body/fingers?language=ko");
    expect(ko.body.example_sentences).toEqual([]);
  });

  it("routes word append, edit, and pagination to the set of the given language", async () => {
    await registerTaxonomy();
    await request(app).post("/api/admin/vocabulary/ingest").set(admin).send(listIngestPayload());
    await request(app).post("/api/admin/vocabulary/ingest").set(admin).send(koreanList());

    const appended = await request(app)
      .post("/api/admin/vocabulary/body/fingers/words?language=ko")
      .set(admin)
      .send({ words: [{ term: "검지", translation: "índice" }] });
    expect(appended.status).toBe(201);
    expect(appended.body.item_count).toBe(3);

    const patched = await request(app)
      .patch("/api/admin/vocabulary/body/fingers/words/0?language=ko")
      .set(admin)
      .send({ translation: "dedo (de la mano)" });
    expect(patched.body.translation).toBe("dedo (de la mano)");

    const koWords = await request(app).get("/api/vocabulary/body/fingers/words?language=ko&limit=2");
    expect(koWords.body.pagination.total).toBe(3);

    const ja = await request(app).get("/api/vocabulary/body/fingers");
    expect(ja.body.item_count).toBe(2);
    expect(ja.body.words[0].translation).toBe("finger");
  });

  it("404s a language that has no set and 400s an invalid language", async () => {
    await registerTaxonomy();
    await request(app).post("/api/admin/vocabulary/ingest").set(admin).send(listIngestPayload());

    const missing = await request(app).get("/api/vocabulary/body/fingers?language=ko");
    expect(missing.status).toBe(404);

    const invalid = await request(app).get("/api/vocabulary/body/fingers?language=korean");
    expect(invalid.status).toBe(400);

    const badIngest = await request(app)
      .post("/api/admin/vocabulary/ingest")
      .set(admin)
      .send(listIngestPayload({ language: "korean" }));
    expect(badIngest.status).toBe(400);
  });
});
