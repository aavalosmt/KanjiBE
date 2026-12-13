# Cola de imágenes pendientes (app → backend → desktop)

La app sube una foto de una página eligiendo el tomo de manga. El servidor la guarda como `pending`. El desktop lista las pendientes, corre OCR y análisis sobre cada una, la sube al tomo con el ingest de manga y la marca como `done`.

## Autenticación

| Ruta | Quién la usa | Clave |
|---|---|---|
| `POST /api/manga` | App | Igual que la fila de abajo, y comparte el mismo límite por minuto. |
| `GET /api/pending-images`, `GET /api/pending-images/:id` | App (solo lectura) | Igual que la fila de abajo. Las lecturas no cuentan para el límite por minuto. |
| `POST /api/pending-images` | App | `X-Upload-Key: <UPLOAD_API_KEY>` o `Authorization: Bearer <UPLOAD_API_KEY>`. La `X-Admin-Key` también sirve. |
| `/api/admin/pending-images/*` | Desktop | `X-Admin-Key` (igual que el resto de `/api/admin/*`). La clave de subida no entra aquí. |

`UPLOAD_API_KEY` solo permite agregar imágenes a la cola: si se filtra, nadie puede editar ni borrar datos con ella. Si la variable no está definida, solo funciona la clave admin.

Límite de frecuencia: con `UPLOAD_API_KEY` se permiten `UPLOAD_RATE_LIMIT_PER_MINUTE` subidas por minuto (default 30), contadas en una ventana fija de un minuto. Al pasarlo responde `429` con el header `Retry-After` y `retry_after_seconds` en el cuerpo. La clave admin no tiene límite. El contador vive en memoria y se reinicia con el servidor.

## `POST /api/manga` (crear un tomo desde la app)

JSON: `title` (requerido) y `volume_number` (string, opcional). Crea un tomo vacío con un id UUID nuevo, para que la app pueda encolar páginas de una novela nueva sin pasar por el desktop. Las páginas llegan después con el ingest del desktop, que hace upsert sobre ese mismo id.

- `201` con el resumen del tomo (`id`, `title`, `volume_number`, `total_pages: null`, `cover_url: null`, `page_count: 0`, fechas) y `already_existed: false`.
- `200` con el tomo existente y `already_existed: true` si ya hay uno con el mismo `title` y `volume_number`, para que un doble toque o un reintento no creen tomos repetidos.
- `400` sin `title`; `401` sin clave; `429` si pasa el límite por minuto.

El tomo aparece en `GET /api/manga` desde que se crea, con `page_count: 0`.

## `POST /api/pending-images`

`multipart/form-data`:

| Campo | Tipo | Descripción |
|---|---|---|
| `image` | archivo | png/jpg/webp/gif, máx. 30 MB |
| `volume_id` | string | id de un tomo existente (los lista `GET /api/manga`) |
| `page` | entero ≥ 0, opcional | página destino |
| `image_checksum` | string, opcional | sha256 hex (con o sin `sha256:`); si viene, se valida contra el archivo |

Cómo se decide `page_index`:

- Si viene `page`, se usa tal cual. Puede ser una página que ya existe en el tomo: el ingest de esa página la reemplaza.
- Si no viene, se asigna al subir: una más que el mayor índice entre las páginas del tomo y las pendientes de ese tomo (de cualquier estado). Así varias fotos subidas en orden quedan consecutivas.

Imágenes repetidas: si la misma imagen (mismo sha256, calculado por el servidor) ya está en cola para ese tomo con estado `pending` o `processing`, no se crea otra pendiente: responde `200` con la existente y `already_queued: true`, aunque esta vez venga otro `page`. Cuando la anterior ya está `done` o `failed`, la imagen se puede volver a encolar.

Respuestas:

- `201` con el registro nuevo y `already_queued: false` (forma abajo).
- `200` con la pendiente existente y `already_queued: true` si la imagen ya estaba en cola.
- `404` si el tomo no existe.
- `409` si otra pendiente `pending` o `processing` ya apunta al mismo `page`; el cuerpo trae `pending_image_id`.
- `400` sin imagen, con `page` inválido o checksum que no coincide.
- `429` si la clave de subida pasó el límite por minuto.

```json
{
  "id": "5d0c8a51-6f1e-4c55-a0d4-2f3c9b8e7a10",
  "volume_id": "9f9a4e2e-9f4a-4b7a-9f9a-4e2e9f4a4b7a",
  "requested_page": null,
  "page_index": 12,
  "image_url": "https://.../uploads/<uuid>.jpg",
  "image_checksum": "9f86d0...",
  "status": "pending",
  "error": null,
  "created_at": "2026-12-13T10:00:00.000Z",
  "updated_at": "2026-12-13T10:00:00.000Z",
  "already_queued": false
}
```

La imagen se guarda con el mismo almacenamiento deduplicado que `POST /api/admin/manga/upload-image`, así que `image_url` e `image_checksum` sirven directo en el ingest: el desktop no tiene que volver a subirla.

## `GET /api/pending-images` (estado para la app)

Con la clave de subida, la app ve lo que subió y en qué va: `GET /api/pending-images?volume_id=&status=&page=&limit=` y `GET /api/pending-images/:id`. Devuelven los mismos datos y en el mismo orden (llegada, `created_at` ascendente) que las rutas admin. No permiten cambiar ni borrar nada, y no cuentan para el límite por minuto.

## Rutas del desktop (`/api/admin/pending-images`)

| Ruta | Uso |
|---|---|
| `GET /?status=&volume_id=&page=&limit=` | Lista paginada, ordenada por llegada (`created_at` ascendente). `status`: `pending`, `processing`, `done` o `failed`. |
| `GET /:id` | Una pendiente. |
| `PATCH /:id` | JSON con `status`, `page_index` y/o `error` (string o `null`). Al menos un campo. |
| `DELETE /:id` | Descarta la pendiente (`204`). El archivo de imagen se conserva. |

Borrar un tomo borra sus pendientes.

## Flujo sugerido para el desktop

1. `GET /api/admin/pending-images?status=pending`.
2. `PATCH /:id` con `{"status":"processing"}`.
3. Descargar `image_url`, correr detección, OCR, tokens, furigana y morfología.
4. Leer el tomo con `GET /api/admin/manga/:volume_id` y llamar a `POST /api/admin/manga/ingest` con una sola página (`page_index`, `image_url`, `image_checksum` de la pendiente). Reenviar `title`, `volume_number` y `cover_url` del tomo, y `total_pages` como `max(actual, page_index + 1)`: el ingest pone en `null` los campos del tomo que no vengan. Las demás páginas del tomo no se tocan.
5. `PATCH /:id` con `{"status":"done"}`, o `{"status":"failed","error":"..."}` si algo falló.
