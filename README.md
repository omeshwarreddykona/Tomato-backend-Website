<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:ff4b2b,100:ff416c&height=210&section=header&text=Tomato%20Live&fontSize=64&fontColor=ffffff&animation=fadeIn" width="100%" alt="Tomato Live"/>

<img src="https://readme-typing-svg.demolab.com?font=Fira+Code&size=22&duration=2800&pause=900&color=FF4B2B&center=true&vCenter=true&width=700&lines=Order+dispatch+%2B+live+tracking+backend;One+order%2C+one+rider;Capacity-safe+under+parallel+dispatch;Live+rider+location+with+ETA" alt="Highlights"/>

![Node.js](https://img.shields.io/badge/Node.js-20.19+-339933?logo=nodedotjs&logoColor=white)
![Express](https://img.shields.io/badge/Express-5-000000?logo=express)
![MongoDB](https://img.shields.io/badge/MongoDB-Atlas-47A248?logo=mongodb&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-GEO-DC382D?logo=redis&logoColor=white)
![BullMQ](https://img.shields.io/badge/Queue-BullMQ-ff4b2b)
![Docker](https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white)

### 🔴 [Live API](https://tomato-backend-website.onrender.com) · 📘 [Swagger UI](https://tomato-backend-website.onrender.com/docs) · 📄 [OpenAPI spec](openapi.json)

**300 orders delivered on the live service · 0 double assignments · 0 capacity breaches**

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
| M3 Rider locations | Redis GEO; offline after 60 s of silence |
| M4 Dispatch | BullMQ worker, nearest free rider, 30 s offers, capacity limit |
| M5 Live tracking | Server-Sent Events with location, status and ETA |
| M6 Payments | Signed webhook, processed once; accept only after payment |
| M7 AI support | Tool calling on real order data (Groq), template fallback, delay reasons |
| G1 Race tests | `test/race.test.js` (set `BASE_URL`) |
| G2 Simulator | `scripts/simulate.js`: 200 orders, 100 moving riders |
| ⭐ Batching | With `BATCHING=true`, prefers a rider already collecting from the same restaurant for a nearby drop |
| ⭐ Surge | Above 20 waiting orders, widens the search from 5 km to 8 km and enables batching |
| ⭐ Rate limiting | On login and support routes |

## 📊 Test results
| Test | Where | Result |
|---|---|---|
| Dispatch race: 30 orders, few riders | Live on Render | ✅ **Passed** |
| Load: 300 orders, 100 riders, sent at once | Live on Render | ✅ **300 delivered, 0 violations, 201 s** |
| Load: 300 orders, 100 riders | Local MongoDB + Redis | ✅ **300 delivered, 0 violations** |

The live load run took 201 s, which is longer than a 2-minute window.

## 🏗️ Architecture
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
Any other transition is rejected.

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

1. **Search:** riders within the radius are sorted by distance.
2. **Filter:** offline, full and already-tried riders are skipped.
3. **Reserve:** the offer and the capacity increase happen in one transaction.
4. **Resolve:** accept assigns the rider; timeout or reject frees the capacity.
5. **Recover:** a sweeper runs every 2 s to pick up anything missed.

## 🛡️ Engineering decisions
| Challenge | Solution |
|---|---|
| Two workers, one order | Unique index: one live offer per order, plus transactions |
| Rider capacity | Atomic conditional increment when the offer is made |
| Late accept | Rejected with `409`; order moves to another rider |
| Lost queue jobs | Sweeper every 2 s recovers offers and unassigned orders |
| Duplicate orders | `Idempotency-Key` per customer |
| Forged or replayed payments | HMAC-SHA256, 5-minute window, unique event id |
| Offline riders | Excluded after 60 s of silence |
| AI making things up | Reply is rejected if it names another status or a number other than the ETA |

## 📘 API
<details open>
<summary><b>Endpoints</b></summary>

| Method | Route | Purpose |
|---|---|---|
| POST | `/api/auth/register`, `/api/auth/login` | Accounts and tokens |
| GET, POST | `/api/restaurants` | Restaurants and menus |
| POST | `/api/orders` | Create order |
| GET | `/api/orders/:id` | Order details |
| POST | `/api/orders/:id/status` | Move order state |
| GET | `/api/orders/:id/track` | Live tracking (SSE) |
| POST | `/api/riders/:id/location` | Rider ping |
| GET | `/api/riders/:id/offers` | Open offers |
| POST | `/api/riders/:id/offers/:offerId/accept` | Accept an offer |
| POST | `/api/riders/:id/offers/:offerId/reject` | Reject an offer |
| POST | `/api/payments/webhook` | Payment events |
| POST | `/api/support/ask` | "Where is my order?" |
| GET | `/api/admin/delays`, `/api/admin/stats` | Operations |
| POST | `/api/eval/actors` | Test data (`EVAL_HOOKS=true`) |

Admin routes need a user whose `role` is set to `admin` in the database.

Errors always look like this: `{ "error": { "code": "...", "message": "..." } }`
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
Needs Node 20.19+, MongoDB (replica set or Atlas) and Redis 6.2+.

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
| `JWT_SECRET`, `WEBHOOK_SECRET` | ✅ | Login tokens and payment signatures |
| `EVAL_HOOKS` | for tests | Enables test data route |
| `GROQ_API_KEY` | optional | AI support; template answers without it |
| `AI_MODEL` | optional | Groq model, default `openai/gpt-oss-20b` |
| `BATCHING` | optional | `true` groups nearby orders |
| `SURGE_AT` | optional | Waiting orders that trigger surge mode, default 20 |
| `RUN_WORKER` | optional | `false` runs an API-only instance |
| `PORT` | optional | Default 3000 |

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
```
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
```
This is an API, so the **View** is the JSON response and the Swagger page.

## ⚡ Complexity and scaling
| Operation | Cost |
|---|---|
| Location ping | Redis GEOADD O(log N), one indexed read |
| Nearby riders | Redis GEOSEARCH, about O(N' + log N), N' = riders in the area |
| Pick a rider | O(k), k = riders within the search radius, using a Set |
| Price an order | O(menu + items), using a Map |
| Order and offer lookups | Indexed, O(log n) |

The API keeps no session state and events go through Redis pub/sub, so you can run more instances behind a load balancer; set `RUN_WORKER=false` on API-only ones. Rate limits are per instance. For city-scale traffic, use paid MongoDB and Redis tiers and split GEO keys by area.

## ⚠️ Known limits
- ETA uses straight-line distance at 20 km/h.
- Batching is simple and chooses riders by restaurant and drop distance; GET /api/riders/:id/route gives the stop order.
- Support answers use a template unless an AI key is set.
- The free hosting tier sleeps when idle and is not sized for heavy traffic.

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