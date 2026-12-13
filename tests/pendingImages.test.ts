import { createHash } from "node:crypto";
import fs from "node:fs";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { config } from "../src/config.js";
import { prisma } from "../src/db.js";
import { resetUploadRateLimit } from "../src/middleware/adminAuth.js";

const app = createApp();
const admin = { "x-admin-key": "test-admin-key" };
const uploader = { "x-upload-key": "test-upload-key" };
const VOLUME_ID = "c4b2f7a1-3d4e-4b0f-8a1b-2e3f4a5b6c7d";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);
const PNG_CHECKSUM = createHash("sha256").update(PNG).digest("hex");

// Each call sends different bytes unless an image is given, so uploads are
// distinct pages and not caught by the duplicate check.
let uploadCounter = 0;
function uniqueImage(): Buffer {
  uploadCounter += 1;
  return Buffer.concat([PNG, Buffer.from(`#${uploadCounter}`)]);
}

function uploadImage(
  fields: Record<string, string> = {},
  headers: Record<string, string> = uploader,
  image: Buffer = uniqueImage()
) {
  const req = request(app).post("/api/pending-images").set(headers);
  for (const [key, value] of Object.entries({ volume_id: VOLUME_ID, ...fields })) {
    req.field(key, value);
  }
  return req.attach("image", image, { filename: "page.png", contentType: "image/png" });
}

async function createVolume(pageIndexes: number[] = []) {
  await prisma.mangaVolume.create({
    data: {
      id: VOLUME_ID,
      title: "Novela",
      pages: {
        create: pageIndexes.map((pageIndex) => ({
          pageIndex,
          imageUrl: `http://localhost:3000/uploads/p${pageIndex}.png`,
          imageChecksum: PNG_CHECKSUM,
          width: 10,
          height: 10
        }))
      }
    }
  });
}

beforeEach(async () => {
  resetUploadRateLimit();
  config.uploadRateLimitPerMinute = 30;
  await prisma.pendingImage.deleteMany();
  await prisma.mangaDialogue.deleteMany();
  await prisma.mangaPage.deleteMany();
  await prisma.mangaVolume.deleteMany();
  await prisma.mangaImageAsset.deleteMany();
});

afterAll(async () => {
  await prisma.$disconnect();
  fs.rmSync("uploads-test", { recursive: true, force: true });
});

describe("POST /api/pending-images", () => {
  it("rejects requests without a key", async () => {
    await createVolume();
    const res = await uploadImage({}, {});
    expect(res.status).toBe(401);
  });

  it("accepts the upload key and the admin key, as header or bearer", async () => {
    await createVolume();
    expect((await uploadImage({}, uploader)).status).toBe(201);
    expect((await uploadImage({}, admin)).status).toBe(201);
    expect((await uploadImage({}, { authorization: "Bearer test-upload-key" })).status).toBe(201);
  });

  it("does not let the upload key into admin routes", async () => {
    const res = await request(app).get("/api/admin/pending-images").set(uploader);
    expect(res.status).toBe(401);
  });

  it("returns 404 for an unknown volume", async () => {
    const res = await uploadImage();
    expect(res.status).toBe(404);
  });

  it("requires an image", async () => {
    await createVolume();
    const res = await request(app).post("/api/pending-images").set(uploader).field("volume_id", VOLUME_ID);
    expect(res.status).toBe(400);
  });

  it("stores the image and assigns the next free page after existing pages", async () => {
    await createVolume([0, 1, 2]);
    const res = await uploadImage({}, uploader, PNG);

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      volume_id: VOLUME_ID,
      requested_page: null,
      page_index: 3,
      image_checksum: PNG_CHECKSUM,
      status: "pending",
      error: null,
      already_queued: false
    });
    expect(res.body.image_url).toMatch(/^http:\/\/localhost:3000\/uploads\/.+\.png$/);
  });

  it("assigns consecutive pages in arrival order and skips past an explicit page", async () => {
    await createVolume();
    const first = await uploadImage();
    const explicit = await uploadImage({ page: "10" });
    const next = await uploadImage();

    expect(first.body.page_index).toBe(0);
    expect(explicit.body).toMatchObject({ requested_page: 10, page_index: 10 });
    expect(next.body.page_index).toBe(11);
  });

  it("accepts a page that already exists in the volume", async () => {
    await createVolume([0]);
    const res = await uploadImage({ page: "0" });
    expect(res.status).toBe(201);
    expect(res.body.page_index).toBe(0);
  });

  it("returns 409 when an active pending image already targets the page", async () => {
    await createVolume();
    const first = await uploadImage({ page: "4" });
    const second = await uploadImage({ page: "4" });

    expect(second.status).toBe(409);
    expect(second.body.pending_image_id).toBe(first.body.id);
  });

  it("allows reusing a page once the earlier pending image is done", async () => {
    await createVolume();
    const first = await uploadImage({ page: "4" });
    await request(app).patch(`/api/admin/pending-images/${first.body.id}`).set(admin).send({ status: "done" });

    expect((await uploadImage({ page: "4" })).status).toBe(201);
  });

  it("rejects a negative or non-numeric page", async () => {
    await createVolume();
    expect((await uploadImage({ page: "-1" })).status).toBe(400);
    expect((await uploadImage({ page: "abc" })).status).toBe(400);
  });

  it("checks image_checksum when it is sent", async () => {
    await createVolume();
    expect((await uploadImage({ image_checksum: `sha256:${PNG_CHECKSUM}` }, uploader, PNG)).status).toBe(201);
    expect((await uploadImage({ image_checksum: "0".repeat(64) })).status).toBe(400);
  });

  it("returns the queued record instead of queueing the same image twice", async () => {
    await createVolume();
    const first = await uploadImage({}, uploader, PNG);
    const again = await uploadImage({ page: "9" }, uploader, PNG);

    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ id: first.body.id, page_index: 0, already_queued: true });
    expect(await prisma.pendingImage.count()).toBe(1);
  });

  it("queues the same image again once the earlier one is done", async () => {
    await createVolume();
    const first = await uploadImage({}, uploader, PNG);
    await request(app).patch(`/api/admin/pending-images/${first.body.id}`).set(admin).send({ status: "done" });

    const again = await uploadImage({}, uploader, PNG);
    expect(again.status).toBe(201);
    expect(again.body.id).not.toBe(first.body.id);
  });

  it("limits uploads per minute with the upload key but not with the admin key", async () => {
    await createVolume();
    config.uploadRateLimitPerMinute = 2;

    expect((await uploadImage()).status).toBe(201);
    expect((await uploadImage()).status).toBe(201);
    const limited = await uploadImage();
    expect(limited.status).toBe(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);

    expect((await uploadImage({}, admin)).status).toBe(201);
  });
});

describe("GET /api/pending-images (status for the app)", () => {
  it("rejects requests without a key", async () => {
    expect((await request(app).get("/api/pending-images")).status).toBe(401);
    expect((await request(app).get("/api/pending-images/some-id")).status).toBe(401);
  });

  it("lists and gets pending images with the upload key, filtered by volume and status", async () => {
    await createVolume();
    const a = await uploadImage();
    const b = await uploadImage();
    await request(app).patch(`/api/admin/pending-images/${a.body.id}`).set(admin).send({ status: "done" });

    const list = await request(app).get(`/api/pending-images?volume_id=${VOLUME_ID}`).set(uploader);
    expect(list.status).toBe(200);
    expect(list.body.data.map((row: { id: string; status: string }) => [row.id, row.status])).toEqual([
      [a.body.id, "done"],
      [b.body.id, "pending"]
    ]);

    const pending = await request(app).get("/api/pending-images?status=pending").set(uploader);
    expect(pending.body.data.map((row: { id: string }) => row.id)).toEqual([b.body.id]);

    const one = await request(app).get(`/api/pending-images/${a.body.id}`).set(uploader);
    expect(one.body).toMatchObject({ id: a.body.id, status: "done" });
    expect((await request(app).get("/api/pending-images/nope").set(uploader)).status).toBe(404);
  });

  it("does not count reads against the upload limit", async () => {
    await createVolume();
    config.uploadRateLimitPerMinute = 1;
    for (let i = 0; i < 3; i += 1) {
      expect((await request(app).get("/api/pending-images").set(uploader)).status).toBe(200);
    }
    expect((await uploadImage()).status).toBe(201);
  });

  it("serves public /info sidecars", async () => {
    const list = await request(app).get("/api/pending-images/info");
    expect(list.status).toBe(200);
    expect(list.body.path).toBe("/api/pending-images");

    const one = await request(app).get("/api/pending-images/some-id/info");
    expect(one.body.path).toBe("/api/pending-images/:id");
  });
});

describe("POST /api/manga (create a volume from the app)", () => {
  it("rejects requests without a key", async () => {
    const res = await request(app).post("/api/manga").send({ title: "Novela" });
    expect(res.status).toBe(401);
  });

  it("creates an empty volume that pending images can target", async () => {
    const res = await request(app).post("/api/manga").set(uploader).send({ title: "Kokoro", volume_number: "1" });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      title: "Kokoro",
      volume_number: "1",
      total_pages: null,
      cover_url: null,
      page_count: 0,
      already_existed: false
    });
    expect(res.body.id).toMatch(/^[0-9a-f-]{36}$/);

    const pending = await request(app)
      .post("/api/pending-images")
      .set(uploader)
      .field("volume_id", res.body.id)
      .attach("image", uniqueImage(), { filename: "page.png", contentType: "image/png" });
    expect(pending.status).toBe(201);
    expect(pending.body.page_index).toBe(0);
  });

  it("returns the existing volume for the same title and number", async () => {
    const first = await request(app).post("/api/manga").set(uploader).send({ title: "Kokoro" });
    const again = await request(app).post("/api/manga").set(uploader).send({ title: "Kokoro" });
    const other = await request(app).post("/api/manga").set(uploader).send({ title: "Kokoro", volume_number: "2" });

    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ id: first.body.id, already_existed: true });
    expect(other.status).toBe(201);
    expect(other.body.id).not.toBe(first.body.id);
  });

  it("requires a title", async () => {
    const res = await request(app).post("/api/manga").set(uploader).send({ title: "  " });
    expect(res.status).toBe(400);
  });

  it("lets the desktop ingest pages into the volume the app created", async () => {
    const volume = await request(app).post("/api/manga").set(uploader).send({ title: "Kokoro" });
    const ingest = await request(app)
      .post("/api/admin/manga/ingest")
      .set(admin)
      .send({
        schema_version: "1.0",
        volume_id: volume.body.id,
        title: "Kokoro",
        total_pages: 1,
        pages: [
          {
            page_index: 0,
            image_url: "http://localhost:3000/uploads/p0.png",
            image_checksum: PNG_CHECKSUM,
            width: 10,
            height: 10,
            dialogues: []
          }
        ]
      });

    expect(ingest.status).toBe(200);
    expect(ingest.body.created).toBe(false);
  });
});

describe("/api/admin/pending-images", () => {
  it("lists in arrival order and filters by status and volume", async () => {
    await createVolume();
    const a = await uploadImage();
    const b = await uploadImage();
    await request(app).patch(`/api/admin/pending-images/${a.body.id}`).set(admin).send({ status: "processing" });

    const all = await request(app).get("/api/admin/pending-images").set(admin);
    expect(all.status).toBe(200);
    expect(all.body.data.map((row: { id: string }) => row.id)).toEqual([a.body.id, b.body.id]);
    expect(all.body.pagination).toEqual({ page: 1, limit: 20, total: 2 });

    const pending = await request(app).get("/api/admin/pending-images?status=pending").set(admin);
    expect(pending.body.data.map((row: { id: string }) => row.id)).toEqual([b.body.id]);

    const other = await request(app).get("/api/admin/pending-images?volume_id=other").set(admin);
    expect(other.body.data).toEqual([]);
  });

  it("rejects an unknown status filter", async () => {
    const res = await request(app).get("/api/admin/pending-images?status=lost").set(admin);
    expect(res.status).toBe(400);
  });

  it("gets, patches and deletes one pending image", async () => {
    await createVolume();
    const created = await uploadImage();
    const path = `/api/admin/pending-images/${created.body.id}`;

    expect((await request(app).get(path).set(admin)).body.id).toBe(created.body.id);

    const failed = await request(app).patch(path).set(admin).send({ status: "failed", error: "OCR vacío" });
    expect(failed.body).toMatchObject({ status: "failed", error: "OCR vacío" });

    const done = await request(app).patch(path).set(admin).send({ status: "done", page_index: 7, error: null });
    expect(done.body).toMatchObject({ status: "done", page_index: 7, error: null });

    expect((await request(app).delete(path).set(admin)).status).toBe(204);
    expect((await request(app).get(path).set(admin)).status).toBe(404);
  });

  it("validates patches and 404s unknown ids", async () => {
    await createVolume();
    const created = await uploadImage();
    const path = `/api/admin/pending-images/${created.body.id}`;

    expect((await request(app).patch(path).set(admin).send({})).status).toBe(400);
    expect((await request(app).patch(path).set(admin).send({ status: "lost" })).status).toBe(400);
    expect((await request(app).patch("/api/admin/pending-images/nope").set(admin).send({ status: "done" })).status).toBe(404);
    expect((await request(app).delete("/api/admin/pending-images/nope").set(admin)).status).toBe(404);
  });

  it("removes pending images when their volume is deleted", async () => {
    await createVolume();
    await uploadImage();
    await prisma.mangaVolume.delete({ where: { id: VOLUME_ID } });
    expect(await prisma.pendingImage.count()).toBe(0);
  });

  it("serves public /info sidecars", async () => {
    const list = await request(app).get("/api/admin/pending-images/info");
    expect(list.status).toBe(200);
    expect(list.body.create.path).toBe("/api/pending-images");

    const one = await request(app).get("/api/admin/pending-images/some-id/info");
    expect(one.body.path).toBe("/api/admin/pending-images/:id");
  });
});
