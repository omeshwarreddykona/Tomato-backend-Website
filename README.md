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

**Live on Render · 0 double assignments · 0 capacity breaches · Grounded AI support**

</div>

---

## 📚 Contents
[Overview](#-overview) · [Requirements](#-requirements-coverage) · [Results](#-test-results) · [Architecture](#%EF%B8%8F-architecture) · [Dispatch](#-how-dispatch-works) · [Design](#%EF%B8%8F-engineering-decisions) · [API](#-api) · [Run it](#-run-it) · [Scaling](#-complexity-and-scaling) · [Limits](#%EF%B8%8F-known-limits) · [Contributor](#-contributor)

## 🎯 Overview
A city with 50,000 food orders a day needs a free rider assigned within seconds. Tomato Live is a backend that guarantees three things:

| 🔒 One order, one rider | 🎒 Capacity respected | 📍 Live tracking |
|---|---|---|
| Parallel workers cannot assign the same order twice | A rider never carries more than their limit | Customers see location, status and ETA as they change |

**In brief:** a customer places an order, pays, and the restaurant prepares it. When it is `READY`, a queue worker offers it to the nearest free rider, who has 30 seconds to accept. The customer then follows the rider live.

## ✅ Requirements coverage
| Requirement | Implementation |
|---|---|
| M1 Auth and roles | JWT for customer, restaurant, rider, admin; Zod validation; one error format |
| M2 State machine | Legal transitions only; idempotent order creation |
| M3 Rider locations | Redis GEO + `riders:seen` sorted set; offline after 60 s of silence |
| M4 Dispatch | BullMQ worker, nearest free rider, 30 s offers, capacity limit |
| M5 Live tracking | Server-Sent Events with location (`{ lat, lng }`), status and ETA |
| M6 Payments | Signed HMAC-SHA256 webhook, processed once; accept only after payment |
| M7 AI support | Tool calling on real order data (Groq), template fallback, delay reasons |
| G1 Race tests | `test/race.test.js` (set `BASE_URL`) |
| G2 Simulator | `scripts/simulate.js`: 200 orders, 100 moving riders |
| ⭐ Batching | With `BATCHING=true`, prefers a rider already collecting from the same restaurant for a nearby drop |
| ⭐ Surge | Above `SURGE_AT` (default 20) waiting orders, widens search from 5 km to 8 km and enables batching |
| ⭐ Rate limiting | On `/api/auth` (20/min) and `/api/support/ask` (30/min) |

## 📊 Test results
| Test | Where | Result |
|---|---|---|
| Smoke suite (`EXPECT_AI=1 npm run smoke`, incl. 30 s late-accept `409`) | Live on Render | ✅ **14/14 passed** |
| Live contract + SSE + AI + auth check | Live on Render | ✅ **30/30 passed** |
| Dispatch race: 30 orders, 8 riders (`test/race.test.js`) | Live on Render | ✅ **Passed (0 violations)** |
| Load: 300 orders, 100 riders (after surge cache + sweep dedup) | Live on Render (free tier) | ⚠️ **286/300 in window · 0 violations · 0 retries · 201 s** |
| Load: 300 orders, 100 riders | Local MongoDB + Redis | ✅ **300 delivered, 0 violations** |

On Render's free tier (`0.1 CPU`), the simulator's order creation/payment/status ramp took ~81 s before the 120 s delivery timer started; once `READY`, the backend delivered 286 orders in ~91 s with zero double assignments, zero capacity breaches, and zero retries.

## 🏗️ Architecture
See **[ARCHITECTURE.md](ARCHITECTURE.md)** for full module layout, schemas, indexes, and guarantees.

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
| **Express API** | Authentication, validation, orders, webhook, tracking stream |
| **MongoDB** | Users, orders, offers and rider load, updated in transactions |
| **Redis GEO** | Latest rider positions and nearby-rider search |
| **BullMQ worker** | Dispatch, kept outside the HTTP request |
| **Redis pub/sub** | Carries live events to every API instance |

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

1. **Search:** riders within 5 km (8 km in surge) are sorted by distance.
2. **Filter:** offline (`> 60 s` silent), full, and already-tried riders (last 5 min) are skipped.
3. **Reserve:** the offer and the capacity increment happen in one transaction.
4. **Resolve:** accept assigns the rider; timeout (`30 s`) or reject frees capacity and re-queues.
5. **Recover:** a sweeper runs every 2 s with 3 s bucketed `jobId` deduplication to recover missed jobs and evict stale riders.

## 🛡️ Engineering decisions
| Challenge | Solution |
|---|---|
| Two workers, one order | Partial unique index (`Offer.orderId` where `live: true`) + transactions |
| Rider capacity | Atomic conditional increment (`load < capacity`) when offering |
| Late accept | Rejected with `409`; order moves to another rider |
| Lost / duplicate queue jobs | Sweeper every 2 s with 3 s bucketed `jobId` deduplication |
| Duplicate orders | Unique `(customerId, idemKey)` index + `bodyHash` check |
| Forged or replayed payments | HMAC-SHA256 on raw body, 5-minute window, unique `eventId` |
| Offline riders | Excluded after 60 s of silence |
| Surge query load | `isSurge()` cached for 2 s + batching index on `(restaurantId, status, riderId)` |
| AI making things up | Forced tool call; reply rejected if it names another status or a number other than `etaMinutes` |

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
| GET | `/api/riders/:id/route` | Planned stop order and ETA for active orders |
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

Requires `Authorization: Bearer <token>` (or `?token=<jwt>`). Emits:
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
Needs Node 20.6+, MongoDB (replica set or Atlas) and Redis 6.2+.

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
| `MONGO_URI`, `REDIS_URL` | ✅ | Data, locations and queue |
| `JWT_SECRET`, `WEBHOOK_SECRET` | ✅ | Login tokens and payment signatures (`whsec_aiopen_r2_test` for evals) |
| `EVAL_HOOKS` | for tests | Set `true` to enable `/api/eval/actors` |
| `GROQ_API_KEY` | optional | AI support; template answers without it |
| `GROQ_URL` | optional | Default `https://api.groq.com/openai/v1/chat/completions` |
| `AI_MODEL` | optional | Groq model, default `openai/gpt-oss-20b` |
| `BATCHING` | optional | `true` groups nearby orders |
| `SURGE_AT` | optional | Waiting orders that trigger surge mode, default `20` |
| `RUN_WORKER` | optional | `false` runs an API-only instance |
| `PORT` | optional | Default `3000` |

`scripts/cleanup.js` counts unfinished test orders; add `--apply` to cancel them.

## 🧭 Try it step by step
Use **Authorize** in Swagger to paste a token.

1. `POST /api/eval/actors` creates riders, restaurants and customers with tokens.
2. As a rider, `POST /api/riders/{id}/location`.
3. As the customer, `POST /api/orders` with an `Idempotency-Key`.
4. Send the signed payment webhook (`scripts/smoke.js` shows how).
5. As the restaurant, set status `ACCEPTED`, then `READY`.
6. As the rider, `GET .../offers` and accept within 30 seconds.
7. As the customer, open `.../track` for live updates.
8. As the rider, set `PICKED_UP`, then `DELIVERED`.

## 📁 Project structure
```text
src/
  models/       data schemas and indexes          (Model)
  controllers/  one file per resource             (Controller)
  routes/       URL to controller mapping
  services/     dispatch worker, events, AI support
  middleware/   auth and error format
  utils/        state machine, signatures, ETA
  config/       OpenAPI spec
scripts/        smoke, simulate, verify, cleanup
test/           unit and race tests
ARCHITECTURE.md detailed design and guarantees
```
This is an API, so the **View** is the JSON response and the Swagger page.

## ⚡ Complexity and scaling
| Operation | Cost |
|---|---|
| Location ping | Redis `GEOADD` + `ZADD` O(log N), one indexed read |
| Nearby riders | Redis `GEOSEARCH`, ~O(N' + log N), N' = riders in radius |
| Pick a rider | O(k), k = riders within radius, using a `Set` |
| Price an order | O(menu + items), using a `Map` |
| Order and offer lookups | Indexed, O(log n) |

The API keeps no session state and events go through Redis pub/sub, so you can run multiple instances behind a load balancer; set `RUN_WORKER=false` on API-only instances. Rate limits are per instance. For city-scale traffic, use paid MongoDB/Redis tiers and split GEO keys by zone.

## ⚠️ Known limits
- ETA uses straight-line distance at 20 km/h rather than road-network routing.
- Batching chooses riders by same restaurant and drop-off distance (`<= 2 km`); `GET /api/riders/:id/route` returns the stop order.
- Behind Cloudflare + Render proxies, `trust proxy: 1` can spread rapid bursts across edge IPs before hitting `429`.
- `X-Signature` expects standard `t=<unix>,v1=<hex>` without spaces after the comma.
- Support answers fall back to a template when `GROQ_API_KEY` is unset or a hallucination guard rejects a reply.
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