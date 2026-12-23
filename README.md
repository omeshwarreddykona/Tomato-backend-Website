<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:ff4b2b,100:ff416c&height=210&section=header&text=Tomato%20Live&fontSize=64&fontColor=ffffff&animation=fadeIn" width="100%" alt="Tomato Live"/>

<img src="https://readme-typing-svg.demolab.com?font=Fira+Code&size=22&duration=2800&pause=900&color=FF4B2B&center=true&vCenter=true&width=700&lines=Order+dispatch+%2B+live+tracking+backend;One+order%2C+one+rider;Capacity-safe+under+parallel+dispatch;Live+rider+location+with+ETA" alt="Highlights"/>

![Node.js](https://img.shields.io/badge/Node.js-20.19+-339933?logo=nodedotjs&logoColor=white)
![Express](https://img.shields.io/badge/Express-5-000000?logo=express)
![MongoDB](https://img.shields.io/badge/MongoDB-Atlas-47A248?logo=mongodb&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-GEO-DC382D?logo=redis&logoColor=white)
![BullMQ](https://img.shields.io/badge/Queue-BullMQ-ff4b2b)
![Docker](https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white)

### 🔴 [Live API](https://tomato-backend-website.onrender.com) · 📘 [Swagger UI](https://tomato-backend-website.onrender.com/docs) · **Spec:** [openapi.json](openapi.json)

</div>

---

## 🎯 The problem
A city with 50,000 food orders a day needs a free rider assigned within seconds, with **no order given to two riders**, **no rider over capacity**, and live tracking for the customer.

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
| G2 Simulator | `scripts/simulate.js`: 200 orders, 100 riders |
| Bonus: batching | With `BATCHING=true`, prefers a rider already collecting from the same restaurant for a nearby drop |
| Bonus: surge | Above 20 waiting orders, searches 8 km and enables batching |
| Bonus: rate limiting | On login and support routes |

## 📊 Test results
| Test | Result |
|---|---|
| Requirement checks (`npm run smoke`), app run locally with Atlas + Redis Cloud | **14 / 14 passed** |
| Load: 300 orders, 100 riders, local MongoDB + Redis | **300 delivered, 0 violations** |

## 🏗️ Architecture
```mermaid
flowchart LR
  C[Customer / Restaurant / Rider] -->|REST + JWT| API[Express API]
  P[Payment provider] -->|signed webhook| API
  API --> M[(MongoDB)]
  API -->|location pings| G[(Redis GEO)]
  API -->|order READY| Q[BullMQ queue]
  Q --> W[Dispatch worker]
  W --> G
  W --> M
  W -->|events| PS[Redis pub/sub]
  API --> PS
  PS -->|SSE| C
```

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
```

## 🛵 How dispatch works
```mermaid
sequenceDiagram
  participant R as Restaurant
  participant A as API
  participant W as Worker
  participant D as Rider
  R->>A: status READY
  A->>W: queue job
  W->>W: nearest free rider, reserve capacity
  W->>D: offer (30 s)
  alt accepted in time
    D->>A: accept
    A-->>D: assigned
  else timeout or reject
    W->>W: release capacity, try next rider
  end
```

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
| POST | `/api/riders/:id/offers/:offerId/accept` `/reject` | Answer an offer |
| POST | `/api/payments/webhook` | Payment events |
| POST | `/api/support/ask` | "Where is my order?" |
| GET | `/api/admin/delays`, `/api/admin/stats` | Operations |
| POST | `/api/eval/actors` | Test data (`EVAL_HOOKS=true`) |

Admin routes need a user whose `role` is set to `admin` in the database.

Errors: `{ "error": { "code": "...", "message": "..." } }`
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
```bash
git clone https://github.com/omeshwarreddykona/Tomato-backend-Website.git
cd Tomato-backend-Website
npm install
cp .env.example .env   # fill in your values
npm run dev
npm run smoke          # in a second terminal
npm run simulate
```
Needs Node 20.19+, MongoDB (replica set or Atlas) and Redis 6.2+.

| Variable | Required | Purpose |
|---|---|---|
| `MONGO_URI`, `REDIS_URL` | ✅ | Data, locations and queue |
| `JWT_SECRET`, `WEBHOOK_SECRET` | ✅ | Login tokens and payment signatures |
| `EVAL_HOOKS` | for tests | Enables test data route |
| `GROQ_API_KEY` | optional | AI support with tool calling (template answers without it) |
| `RUN_WORKER` | optional | `false` runs an API-only instance |
| `AI_MODEL` | optional | Groq model, default `openai/gpt-oss-20b` |
| `BATCHING` | optional | `true` groups nearby orders |
| `SURGE_AT` | optional | Waiting orders that trigger surge mode, default 20 |
| `PORT` | optional | Default 3000 |

## 📁 MVC structure
```
src/
  models/       data schemas and indexes          (Model)
  controllers/  one file per resource             (Controller)
  routes/       URL to controller mapping
  services/     dispatch worker, events, AI support
  middleware/   auth and error format
  utils/        state machine, signatures, ETA
  config/       OpenAPI spec
```
This is an API, so the **View** is the JSON response and the Swagger page.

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

## ⚡ Complexity and scaling
| Operation | Cost |
|---|---|
| Location ping | Redis GEOADD O(log N), one indexed read |
| Nearby riders | Redis GEOSEARCH, about O(N' + log N), N' = riders in the area |
|| Pick a rider | O(k), k = riders within the search radius, using a Set |
| Price an order | O(menu + items), using a Map |
| Order and offer lookups | Indexed, O(log n) |

The API keeps no session state and events go through Redis pub/sub, so you can run more instances behind a load balancer; set `RUN_WORKER=false` on API-only ones. Rate limits are per instance. For city-scale traffic, use paid MongoDB and Redis tiers and split GEO keys by area.

## ⚠️ Known limits
ETA uses straight-line distance at 20 km/h. Order batching is simple and does not plan two-stop routes. Support answers use a template unless an AI key is set. The free hosting tier sleeps when idle and is not sized for heavy traffic.

<div align="center">

**Built by Kona Omeshwar Reddy** · [Repository](https://github.com/omeshwarreddykona/Tomato-backend-Website)

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:ff416c,100:ff4b2b&height=100&section=footer" width="100%" alt=""/>
</div>
