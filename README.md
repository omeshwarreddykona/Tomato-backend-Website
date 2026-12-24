<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:ff4b2b,100:ff416c&height=210&section=header&text=Tomato%20Live&fontSize=64&fontColor=ffffff&animation=fadeIn" width="100%" alt="Tomato Live"/>

<img src="https://readme-typing-svg.demolab.com?font=Fira+Code&size=22&duration=2800&pause=900&color=FF4B2B&center=true&vCenter=true&width=700&lines=Order+dispatch+%2B+live+tracking+backend;One+order%2C+one+rider;Capacity-safe+under+parallel+dispatch;Live+rider+location+with+ETA" alt="Highlights"/>

![Node.js](https://img.shields.io/badge/Node.js-20.6+-339933?logo=nodedotjs&logoColor=white)
![Express](https://img.shields.io/badge/Express-5-000000?logo=express)
![MongoDB](https://img.shields.io/badge/MongoDB-Atlas-47A248?logo=mongodb&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-GEO-DC382D?logo=redis&logoColor=white)
![BullMQ](https://img.shields.io/badge/Queue-BullMQ-ff4b2b)
![Docker](https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white)

### 🔴 [Live API](https://tomato-backend-website.onrender.com) · 📘 [Swagger UI](https://tomato-backend-website.onrender.com/docs) · 🏗️ [Architecture](ARCHITECTURE.md) · 📄 [OpenAPI spec](openapi.json)

**300/300 orders delivered live on Render · 0 double assignments · 0 capacity breaches · 0 retries**

</div>

---

## 📚 Contents
[Overview](#-overview) · [Requirements](#-requirements-coverage) · [Results](#-test-results) · [Architecture](#%EF%B8%8F-architecture) · [Dispatch](#-how-dispatch-works) · [Design](#%EF%B8%8F-engineering-decisions) · [API](#-api) · [Run it](#-run-it) · [Scaling](#-complexity-and-scaling) · [AI Usage](#-ai-usage-log) · [Limits](#%EF%B8%8F-known-limits) · [Contributor](#-contributor)

## 🎯 Overview
When a city handles 50,000 food orders a day, every ready order needs the nearest free rider within seconds—without double assignments or overloaded riders. Tomato Live focuses on three guarantees:

| 🔒 One order, one rider | 🎒 Capacity respected | 📍 Live tracking |
|---|---|---|
| Parallel workers cannot assign the same order twice | A rider never carries more than their limit | Customers follow location, status, and ETA as they update |

A customer places an order, pays, and the restaurant prepares it. Once marked `READY`, a queue worker offers it to the nearest free rider, who has 30 seconds to accept. From there, the customer tracks the rider live until delivery.

## ✅ Requirements coverage
| Requirement | Implementation |
|---|---|
| M1 Auth and roles | JWT for customer, restaurant, rider, and admin; Zod validation; single error format |
| M2 State machine | Legal transitions only; idempotent order creation |
| M3 Rider locations | Redis GEO + `riders:seen` timestamps; offline after 60 s of silence |
| M4 Dispatch | BullMQ worker, nearest free rider, 30 s offers, capacity enforcement |
| M5 Live tracking | Server-Sent Events with `{ lat, lng }`, status, and updating ETA |
| M6 Payments | Signed HMAC-SHA256 webhook, processed once; accept only after payment |
| M7 AI support | Groq tool calling on real order data, template fallback, delay reasons |
| G1 Race tests | `test/race.test.js` (set `BASE_URL`) |
| G2 Simulator | `scripts/simulate.js`: 200 orders and 100 moving riders |
| ⭐ Batching | With `BATCHING=true`, prefers a rider already picking up from the same restaurant for a nearby drop |
| ⭐ Surge | Above `SURGE_AT` (default 20) waiting orders, widens search from 5 km to 8 km and enables batching |
| ⭐ Rate limiting | Applied on `/api/auth` (20/min) and `/api/support/ask` (30/min) |

## 📊 Test results
| Test | Where | Result |
|---|---|---|
| Smoke suite (`EXPECT_AI=1 npm run smoke`, incl. 30 s late-accept `409`) | Live on Render | ✅ **14/14 passed** |
| Live contract + SSE + AI + auth checks | Live on Render | ✅ **30/30 passed** |
| Dispatch race: 30 orders, 8 riders (`test/race.test.js`) | Live on Render | ✅ **Passed · 0 violations** |
| Load: 300 orders, 100 riders | Live on Render (free tier) | ✅ **300/300 delivered · 0 violations · 0 retries · 217 s** |
| Load: 300 orders, 100 riders | Local MongoDB + Redis | ✅ **300/300 delivered · 0 violations** |

On Render's free tier (`0.1 CPU`), all 300 orders finished with **0 double assignments, 0 capacity breaches, 0 retries, and 0 leftovers**—about **107 s** from first delivery to completion after the initial order-creation and payment ramp.

## 🏗️ Architecture
For module details, schemas, indexes, trade-offs, and concurrency guarantees, see **[ARCHITECTURE.md](ARCHITECTURE.md)**.

```mermaid
flowchart LR
  C([Customer / Restaurant / Rider]) -->|REST + JWT| API[Express API]
  P([Payment provider]) -->|signed webhook| API
  API --> M[(MongoDB)]
  API -->|location pings| G[(Redis GEO)]
  API -->|order READY| Q[/BullMQ queue/]
  Q --> W[Dispatch worker]
  W --> G
  W --> M
  W -->|events| PS{{Redis pub/sub}}
  API --> PS
  PS -->|SSE| C

  classDef app fill:#ff4b2b,stroke:#b8331c,color:#fff
  classDef store fill:#1f2937,stroke:#111827,color:#fff
  class API,W app
  class M,G,Q,PS store
```

| Part | Job |
|---|---|
| **Express API** | Auth, validation, orders, webhook verification, and SSE tracking |
| **MongoDB** | Users, orders, offers, and rider load updated in transactions |
| **Redis GEO** | Latest rider positions and radius search |
| **BullMQ worker** | Async dispatch kept out of the HTTP request path |
| **Redis pub/sub** | Fans live order events out across API instances |

## 🔄 Order lifecycle
```mermaid
stateDiagram-v2
  direction LR
  [*] --> PLACED
  PLACED --> ACCEPTED: paid
  ACCEPTED --> READY
  READY --> PICKED_UP
  PICKED_UP --> DELIVERED
  PLACED --> CANCELLED
  ACCEPTED --> CANCELLED
  READY --> CANCELLED: admin
  DELIVERED --> [*]
  CANCELLED --> [*]
```
Any other transition is rejected with `409 Conflict`.

## 🛵 How dispatch works
```mermaid
sequenceDiagram
  autonumber
  participant R as Restaurant
  participant A as API
  participant W as Worker
  participant D as Rider
  R->>A: status READY
  A->>W: queue job
  W->>W: find nearest free rider, reserve capacity
  W->>D: offer, valid for 30 s
  alt accepted in time
    D->>A: accept
    A-->>D: assigned
  else timeout or reject
    W->>W: release capacity, try next rider
  end
```

1. **Search:** riders within 5 km (8 km during surge) are returned sorted by distance.
2. **Filter:** offline (`> 60 s` silent), full, and recently tried riders (last 5 min) are skipped.
3. **Reserve:** creating the offer and incrementing rider load run in one transaction.
4. **Resolve:** accepting assigns the rider; a 30 s timeout or rejection frees capacity and re-queues.
5. **Recover:** a sweeper runs every 2 s with 3 s bucketed `jobId` deduplication to catch missed jobs and drop stale riders.

## 🛡️ Engineering decisions
| Challenge | Solution |
|---|---|
| Two workers, one order | Partial unique index (`Offer.orderId` where `live: true`) + transactions |
| Rider capacity | Atomic conditional increment (`load < capacity`) on offer creation |
| Late accept | Rejected with `409`; offer expires and moves to the next rider |
| Lost or duplicate queue jobs | Sweeper every 2 s with 3 s bucketed `jobId` deduplication |
| Duplicate orders | Unique `(customerId, idemKey)` index + request `bodyHash` check |
| Forged or replayed payments | HMAC-SHA256 on raw body, 5-minute window, unique `eventId` |
| Offline riders | Filtered out after 60 s without a ping |
| Surge & batching load | `isSurge()` cached 2 s + index on `(restaurantId, status, riderId)` |
| AI hallucinations | Forced tool call; rejects replies naming another status or a number other than `etaMinutes` |

## 📘 API
<details open>
<summary><b>Endpoints</b></summary>

| Method | Route | Purpose |
|---|---|---|
| GET | `/health` | Health check (`{ "ok": true }`) |
| POST | `/api/auth/register`, `/api/auth/login` | Accounts and JWT tokens |
| GET, POST | `/api/restaurants` | Restaurants and menus |
| POST | `/api/orders` | Create order (requires `Idempotency-Key`) |
| GET | `/api/orders/:id` | Order details (`id`, `status`, `total`) |
| POST | `/api/orders/:id/status` | Move order state |
| GET | `/api/orders/:id/track` | Live tracking (SSE) |
| POST | `/api/riders/:id/location` | Rider location ping |
| GET | `/api/riders/:id/offers` | Open offers (`{ offers: [{ offer_id, order_id }] }`) |
| GET | `/api/riders/:id/route` | Stop order and ETA for active orders |
| POST | `/api/riders/:id/offers/:offerId/accept` | Accept an offer |
| POST | `/api/riders/:id/offers/:offerId/reject` | Reject an offer |
| POST | `/api/payments/webhook` | Signed payment webhook |
| POST | `/api/support/ask` | "Where is my order?" / "Why is it late?" |
| GET | `/api/admin/delays`, `/api/admin/stats` | Operations (`admin` role) |
| POST | `/api/eval/actors` | Test actors (`EVAL_HOOKS=true`) |

Admin routes require a user whose `role` is set to `admin` in the database.

Errors always follow: `{ "error": { "code": "...", "message": "..." } }`
</details>

<details>
<summary><b>SSE tracking channel (<code>GET /api/orders/:id/track</code>)</b></summary>

Authenticate with `Authorization: Bearer <token>` (or `?token=<jwt>`). Events pushed:
- `event: snapshot` — `{ "status", "location": { "lat", "lng" } | null, "etaMinutes": number | null }`
- `event: assigned` — `{ "riderId" }`
- `event: location` — `{ "location": { "lat", "lng" }, "etaMinutes" }`
- `event: status` — `{ "status" }`
- Heartbeat comment `: ping` every 15 s
</details>

<details>
<summary><b>Example: create an order</b></summary>

```http
POST /api/orders
Authorization: Bearer <token>
Idempotency-Key: 7f3c9a12-demo

{ "restaurant_id": "<id>", "items": [{ "item_id": "1", "qty": 2 }],
  "dropoff": { "lat": 17.385, "lng": 78.4867 } }
```
</details>

## 🚀 Run it
Requires Node 20.6+, MongoDB (replica set or Atlas), and Redis 6.2+.

```bash
git clone https://github.com/omeshwarreddykona/Tomato-backend-Website.git
cd Tomato-backend-Website
npm install
cp .env.example .env   # fill in your values
npm run dev
npm run smoke          # in a second terminal
npm run simulate
```

| Variable | Required | Purpose |
|---|---|---|
| `MONGO_URI`, `REDIS_URL` | ✅ | Data, locations, and queue |
| `JWT_SECRET`, `WEBHOOK_SECRET` | ✅ | Login tokens and payment signatures (`whsec_aiopen_r2_test` for evals) |
| `EVAL_HOOKS` | for tests | Set `true` to enable `/api/eval/actors` |
| `GROQ_API_KEY` | optional | AI support; falls back to template without it |
| `GROQ_URL` | optional | Default `https://api.groq.com/openai/v1/chat/completions` |
| `AI_MODEL` | optional | Groq model, default `openai/gpt-oss-20b` |
| `BATCHING` | optional | `true` groups nearby orders |
| `SURGE_AT` | optional | Waiting orders that trigger surge mode, default `20` |
| `RUN_WORKER` | optional | `false` runs an API-only instance |
| `PORT` | optional | Default `3000` |

`scripts/cleanup.js` counts unfinished test orders; pass `--apply` to cancel them.

## 🧭 Try it step by step
No fixed seed accounts are stored in the repo—generate fresh tokens with `POST /api/eval/actors` (when `EVAL_HOOKS=true`) or register via `POST /api/auth/register`. Paste a JWT token via **Authorize** in Swagger:

1. `POST /api/eval/actors` creates riders, restaurants, and customers with tokens.
2. As a rider, ping `POST /api/riders/{id}/location`.
3. As the customer, place `POST /api/orders` with an `Idempotency-Key`.
4. Send the signed payment webhook (`scripts/smoke.js` shows the exact signing format).
5. As the restaurant, update status to `ACCEPTED`, then `READY`.
6. As the rider, check `GET .../offers` and accept within 30 seconds.
7. As the customer, open `.../track` to stream live updates.
8. As the rider, move status to `PICKED_UP`, then `DELIVERED`.

## 📁 Project structure
```text
src/
  models/         data schemas and indexes          (Model)
  controllers/    one file per resource             (Controller)
  routes/         URL to controller mapping
  services/       dispatch worker, events, AI support
  middleware/     auth and error format
  utils/          state machine, signatures, ETA
  config/         OpenAPI spec
scripts/          smoke, simulate, verify, cleanup
test/             unit and race tests
ARCHITECTURE.md   detailed design, trade-offs, and guarantees
```
Because this is a backend API, the **View** is the JSON response and Swagger UI.

## ⚡ Complexity and scaling
| Operation | Cost |
|---|---|
| Location ping | Redis `GEOADD` + `ZADD` O(log N), one indexed read |
| Nearby riders | Redis `GEOSEARCH`, ~O(N' + log N), N' = riders in radius |
| Pick a rider | O(k), k = riders within radius, using a `Set` |
| Price an order | O(menu + items), using a `Map` |
| Order and offer lookups | Indexed, O(log n) |

The API holds no session state and routes live events through Redis pub/sub, so multiple instances can run behind a load balancer (set `RUN_WORKER=false` on API-only nodes). Rate limits are per instance. For full city scale, use paid MongoDB/Redis tiers and shard GEO keys by zone.

## 🤖 AI usage log
- **In-app AI (`POST /api/support/ask`):** Uses Groq (`openai/gpt-oss-20b`) with forced `get_order` tool calling so answers come only from live MongoDB/Redis state; a guard rejects invented statuses or numbers other than `etaMinutes` and falls back to a deterministic template.
- **Development assistance:** Used AI tools for code review, README/ARCHITECTURE drafting, identifying the `GROQ_URL` fallback guard and accidental overwrite in `ff66993`, optimizing BullMQ sweep deduplication and surge caching, and verifying edge cases against live Render tests.

## ⚠️ Known limits
- ETA uses straight-line distance at 20 km/h rather than road-network routing.
- Batching picks riders by same restaurant and nearby drop-off (`<= 2 km`); `GET /api/riders/:id/route` returns the stop order.
- Behind Cloudflare + Render proxies, `trust proxy: 1` can spread rapid bursts across edge IPs before hitting `429`.
- `X-Signature` expects `t=<unix>,v1=<hex>` without spaces after the comma.
- Support answers fall back to a template if `GROQ_API_KEY` is unset or a guard check rejects a reply.
- Free-tier hosting sleeps when idle and throttles CPU under sudden bursts.

## 👤 Contributor
<div align="center">

<a href="https://github.com/omeshwarreddykona">
  <img src="https://github.com/omeshwarreddykona.png" width="110" alt="Kona Omeshwar Reddy"/>
</a>

**Kona Omeshwar Reddy**<br/>
Design and backend development<br/>
[GitHub](https://github.com/omeshwarreddykona) · [Repository](https://github.com/omeshwarreddykona/Tomato-backend-Website)

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:ff416c,100:ff4b2b&height=100&section=footer" width="100%" alt=""/>
</div>