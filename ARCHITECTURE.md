# Tomato Live — Architecture

Tomato Live is an order dispatch and live tracking backend designed for high-concurrency food delivery: one rider per order, strict capacity limits, signed idempotent payments, grounded AI support, and real-time tracking with ETA.

## System Overview

```mermaid
flowchart LR
  C([Customer / Restaurant / Rider / Admin]) -->|REST + JWT| API[Express 5 API]
  P([Payment provider]) -->|HMAC-SHA256 webhook| API
  API --> M[(MongoDB)]
  API -->|GEOADD + ZADD pipeline| G[(Redis GEO + ZSET)]
  API -->|order READY| Q[/BullMQ queue: dispatch/]
  Q --> W[Async Dispatch Worker]
  W --> G
  W --> M
  W -->|events| PS{{Redis pub/sub: orders}}
  API --> PS
  PS -->|SSE| C
  API -->|optional tool call| AI([Groq LLM])
```

## Module Layout

| Path | Responsibility |
|---|---|
| `src/server.js` | Required env checks, MongoDB connection + index init, worker startup, HTTP server |
| `src/app.js` | `helmet`, `cors`, raw webhook body before JSON parser, Swagger `/docs`, `/health`, unified error handler |
| `src/models/index.js` | Mongoose schemas and indexes (`User`, `Restaurant`, `Rider`, `Order`, `Offer`, `PaymentEvent`) |
| `src/routes/index.js` | Route wiring, JWT/role guards, rate limits (`/api/auth`, `/api/support/ask`) |
| `src/controllers/*` | Resource controllers (`auth`, `restaurant`, `order`, `rider`, `route`, `payment`, `support`, `admin`, `eval`) |
| `src/services/dispatch.js` | Redis GEO client, BullMQ queue/worker, transactions, surge/batching dispatch, expiry, sweeper |
| `src/services/events.js` | Redis pub/sub bridge across API instances for SSE streams |
| `src/services/support.js` | Tool-calling AI support with status/number hallucination guard and template fallback |
| `src/utils/logic.js` | Order state machine (`FLOW`), HMAC-SHA256 webhook verification, haversine distance/ETA, `delayReason` |
| `src/middleware/*` | JWT auth + ownership (`self`) and `{ error: { code, message } }` formatting |

## Data Model & Key Indexes

- **`User`**: unique `email`, bcryptjs hash, `role` (`customer`, `restaurant`, `rider`, `admin`).
- **`Restaurant`**: `ownerId` (indexed), `name`, `location` (`[lng, lat]`), `openMenu`, `menu`.
- **`Rider`**: `_id`, `capacity` (default `2`), `load` (`min: 0`).
- **`Order`**:
  - unique `(customerId, idemKey)` for idempotent order creation
  - `{ status, riderId, dispatchAt }` for sweeper/dispatch scans
  - `{ riderId, status }` for live location fan-out
  - `{ restaurantId, status, riderId }` for batching peer lookup
- **`Offer`**:
  - partial unique `{ orderId: 1 }` where `{ live: true }` (guarantees one live offer or active assignment per order)
  - `{ orderId, createdAt }`, `{ riderId, status }`, `{ status, expiresAt }`
- **`PaymentEvent`**: unique `eventId` for webhook replay idempotency.

## Core Guarantees

### 1. Double-Assignment & Capacity Safety
- Dispatch never runs in the HTTP request; moving an order to `READY` enqueues a BullMQ job (`concurrency: 20`).
- In a single MongoDB transaction, `dispatch()` conditionally increments `Rider.load` only when `load < capacity`, verifies the order is still `READY` with `riderId: null`, and inserts an `Offer`.
- Any concurrent worker loses to the partial unique index (`11000`) or `ORDER_CHANGED` and exits cleanly.

### 2. Offer Timeout (30 s) & Late Accept
- Each offer schedules a 30-second delayed `expire` job, backed by the 2-second sweeper.
- `accept` requires `status: 'PENDING'`, `live: true`, and `expiresAt > now`; late accepts return `409 Conflict`.
- `release()` atomically marks the offer `EXPIRED` (`live: false`), decrements `Rider.load`, resets `dispatchAt`, and re-queues dispatch while skipping riders offered that order in the last 5 minutes.

### 3. Rider Location Scaling & Offline Detection
- `POST /api/riders/:id/location` pipelines `GEOADD riders:geo` and `ZADD riders:seen` (`O(log N)`).
- Only active orders (`READY`/`PICKED_UP`) for that rider are queried via `{ riderId, status }`, and `{ location: { lat, lng }, etaMinutes }` events are published via Redis pub/sub so API instances stay stateless.
- Riders silent `> 60 s` are excluded in `dispatch()` and evicted in batches by `sweep()`.

### 4. Surge, Batching & Queue Hygiene
- Above `SURGE_AT` (default `20`) waiting orders, `isSurge()` (cached 2 s) widens the GEO search from `5 km` to `8 km` and prioritizes riders already assigned a nearby drop-off (`<= 2 km`) from the same restaurant.
- `sweep()` uses 3-second bucketed `jobId` keys (`${orderId}-${bucket}`) so duplicate pending jobs are collapsed by BullMQ instead of flooding Redis and MongoDB.

### 5. Payments & Grounded AI Support
- `POST /api/payments/webhook` reads the raw request body before `express.json()`, verifies `X-Signature: t=<unix>,v1=<hex>` with timing-safe HMAC-SHA256 inside a 5-minute window, and atomically records `PaymentEvent` and marks the order `PAID`.
- Orders cannot transition to `ACCEPTED` until `paymentStatus === 'PAID'`.
- `POST /api/support/ask` forces a `get_order` tool call, rejects any reply naming another status or any number other than `etaMinutes`, and falls back to a grounded template if `GROQ_API_KEY` is missing or validation fails.

## Trade-offs

| Decision | Benefit | Trade-off |
|---|---|---|
| **Partial unique index + MongoDB transactions** | Guarantees zero double assignments and strict capacity even under parallel workers | Extra DB round-trip latency per offer (noticeable on free-tier Atlas) |
| **Reserve rider capacity at offer time** | Prevents overbooking a rider while multiple offers are in flight | A rider who ignores an offer temporarily holds a slot for up to 30 s |
| **Redis GEO + pub/sub instead of PostGIS** | Sub-millisecond `GEOADD`/`GEOSEARCH` and simple cross-instance SSE fan-out | Single hot key until sharded by zone; positions are ephemeral |
| **SSE instead of WebSockets** | Simpler one-way HTTP streaming, easy reconnection, and proxy compatibility | Rider location updates go over HTTP `POST` instead of one bidirectional socket |
| **Straight-line ETA (20 km/h)** | Zero external API cost or latency | Less accurate than live traffic and road-network routing |
| **In-memory rate limiting** | Zero extra infrastructure | Limits are per instance; behind Cloudflare + Render, `trust proxy: 1` splits bursts across edge IPs |

## Known Limits & Next Steps
- Replace straight-line ETA (20 km/h) with road-network routing.
- Move off free-tier limits and shard `riders:geo` by city zone for horizontal scaling.
- Raise `trust proxy` from `1` to `2` behind Cloudflare + Render proxies for strict per-client rate limiting.
- Trim whitespace when parsing `X-Signature` header parts.