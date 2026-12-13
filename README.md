# Food Delivery Backend (`API_CONTRACT.md` v1.1 + Addendum v1.2)

Render-ready **Node.js 18+ / Express / MongoDB Atlas M0 (Mongoose) / Socket.IO** backend written in **100% plain CommonJS JavaScript** serving both the **Customer Website** and **Admin Dashboard**, tuned for free-tier reliability, low bandwidth, and hardened abuse protection.

---

## Tech Stack
- **Runtime & Framework**: Node.js 18+, Express 4 (CommonJS `.js`)
- **Database**: MongoDB Atlas M0 (`food_delivery_v2`) via Mongoose (`maxPoolSize: 5`, `autoIndex: false` in production)
- **Realtime**: Socket.IO 4 on the same HTTP server (`websocket` transport only, ID-only payloads, no change streams)
- **Auth & Security**: JWT (`jsonwebtoken`), `bcryptjs`, `helmet`, strict `cors`, `express-rate-limit`, MongoDB TTL lockout (`LoginLockout`), `express-mongo-sanitize`, `joi`, `compression`, `morgan`, upload magic-byte checks, optional Cloudflare Turnstile
- **Uploads & Payments**: `multer` (memory storage only) + `cloudinary` (1200 px max, `q_auto`, `f_auto`, auto-cleanup on replace/delete), `razorpay` (HMAC-SHA256 verification & raw-body webhooks)
- **Tests**: Jest, Supertest, `mongodb-memory-server`, `socket.io-client`

---

## Folder Structure

```text
.
├── .env.example                 # Environment variable template (names only)
├── .gitignore                   # Ignores node_modules, .env*, coverage, logs, .DS_Store
├── README.md                    # Setup, free-tier notes, realtime & deployment guide
├── package.json                 # Dependencies, Node 18+ engine, npm scripts
├── package-lock.json            # Deterministic npm lockfile
├── postman/
│   └── food-delivery-backend.postman_collection.json
├── src/
│   ├── app.js                   # Express app, security middleware, CORS, routes
│   ├── server.js                # HTTP server, Socket.IO attach, graceful shutdown
│   ├── config/
│   │   ├── cloudinary.js        # Cloudinary upload (1200px, q_auto, f_auto) & delete
│   │   ├── commonPasswords.json # Common-password blocklist for registration
│   │   ├── cors.js              # Shared CORS allowlist for REST API & Socket.IO
│   │   ├── db.js                # Atlas M0 Mongoose connection pool config
│   │   ├── disposableDomains.json # Disposable email domain blocklist
│   │   ├── env.js               # Env loader & production JWT_SECRET validation
│   │   ├── fees.js              # Delivery fee & GST constants
│   │   └── razorpay.js          # Razorpay client factory
│   ├── controllers/
│   │   ├── adminController.js   # Dashboard $facet stats (cached 45s), payments, users
│   │   ├── authController.js    # Register/login, Turnstile, email+IP lockout, tokens
│   │   ├── orderController.js   # Server-priced orders, status lifecycle, refunds
│   │   ├── paymentController.js # Razorpay verify, retry, raw-body webhooks
│   │   ├── productController.js # Public menu & admin product CRUD + text search
│   │   └── vendorController.js  # Public & admin vendor CRUD + text search
│   ├── middleware/
│   │   ├── auth.js              # JWT verify + DB role re-check
│   │   ├── cacheControl.js      # Addendum B Cache-Control headers
│   │   ├── errorHandler.js      # Safe error formatting (no body logs / prod stacks)
│   │   ├── idempotency.js       # Order Idempotency-Key deduplication
│   │   ├── rateLimiter.js       # Addendum C IP/user/admin rate limiters + Retry-After
│   │   ├── upload.js            # Multer memory storage + JPEG/PNG/WEBP magic bytes
│   │   └── validate.js          # Joi validation, ObjectId & search sanitizers
│   ├── models/
│   │   ├── LoginLockout.js      # Email+IP SHA-256 lockout records with TTL index
│   │   ├── Order.js             # Orders + compound/partial indexes
│   │   ├── Product.js           # Menu items + compound & $text search indexes
│   │   ├── User.js              # Users + unique email index
│   │   └── Vendor.js            # Restaurants + $text search & sort indexes
│   ├── realtime/
│   │   └── index.js             # Socket.IO server, room auth, caps & ID-only emitters
│   ├── routes/
│   │   ├── authRoutes.js
│   │   ├── orderRoutes.js
│   │   ├── paymentRoutes.js
│   │   ├── productRoutes.js
│   │   ├── vendorRoutes.js
│   │   └── admin/               # Admin auth, dashboard, vendors, products, orders, payments, users
│   ├── scripts/
│   │   ├── cleanupCancelledOrders.js # Optional old unpaid Cancelled order cleanup
│   │   └── syncIndexes.js       # Required post-deploy index sync & unique email check
│   ├── seed/
│   │   ├── seedAdmin.js         # Creates/promotes admin from ADMIN_* env vars
│   │   └── seedDemoData.js      # Local-only demo data seeder (blocked in production)
│   └── utils/
│       ├── apiResponse.js       # Unified response envelope & pagination helpers
│       ├── asyncHandler.js      # Async Express error wrapper
│       ├── loginLockout.js      # Email+IP lockout counter & hash helpers
│       ├── orderPricing.js      # Server-side subtotal, delivery fee & GST math
│       └── statsCache.js        # 45 s in-memory dashboard stats cache
└── tests/
    ├── setup.js                 # mongodb-memory-server lifecycle & index sync
    ├── api.test.js              # 18 v1.1 API contract integration tests
    ├── security.test.js         # 11 rate-limit, lockout, CORS, search & auth tests
    └── realtime.test.js         # 6 Socket.IO auth, room, cap & debounce tests
```

---

## Environment Variables (Names Only)

Copy `.env.example` to `.env` and populate values (never commit `.env`):

| Variable | Purpose |
|---|---|
| `NODE_ENV` | Runtime mode (`development` locally; set to `production` on Render) |
| `PORT` | HTTP port (default `5000`; Render sets this automatically) |
| `MONGO_URI` | MongoDB connection string pointing to `/food_delivery_v2` |
| `JWT_SECRET` | Random secret signing JWTs (**must be 32+ chars in production** or server refuses to start) |
| `JWT_EXPIRES_IN` | Customer JWT lifetime (default `1d`) |
| `ADMIN_JWT_EXPIRES_IN` | Admin JWT lifetime (default `8h`) |
| `CLIENT_URL` | Deployed Customer frontend origin (Vercel HTTPS URL, no trailing slash) |
| `ADMIN_URL` | Deployed Admin dashboard origin (Vercel HTTPS URL, no trailing slash) |
| `RAZORPAY_KEY_ID` | Razorpay API Key ID (use Test Mode key locally) |
| `RAZORPAY_KEY_SECRET` | Razorpay API Key Secret (server-only) |
| `RAZORPAY_WEBHOOK_SECRET` | Secret configured on your Razorpay Webhook |
| `CLOUDINARY_CLOUD_NAME` | Cloudinary cloud name |
| `CLOUDINARY_API_KEY` | Cloudinary API key |
| `CLOUDINARY_API_SECRET` | Cloudinary API secret |
| `ADMIN_EMAIL` | Seeded admin login email (used by `npm run seed:admin`) |
| `ADMIN_PASSWORD` | Seeded admin password (min 8 chars recommended, used by `npm run seed:admin`) |
| `ADMIN_NAME` | Seeded admin display name (used by `npm run seed:admin`) |
| `TURNSTILE_SECRET` | *(Optional)* Cloudflare Turnstile secret key for server-side registration verification |

### Notes on `TURNSTILE_SECRET` & `ADMIN_JWT_EXPIRES_IN`
- **`TURNSTILE_SECRET` (optional)**: When unset or empty, registration works without `turnstileToken` (fully backwards-compatible with existing clients). When set, `POST /api/auth/register` requires a valid `turnstileToken` and verifies it against Cloudflare's `siteverify` API. Pair it with `VITE_TURNSTILE_SITE_KEY` on the customer frontend.
- **`ADMIN_JWT_EXPIRES_IN` (default `8h`)**: Shorter session lifetime for admin tokens compared to customer tokens (`JWT_EXPIRES_IN`, default `1d`). Admin role is also re-read from MongoDB on every API request and Socket.IO handshake.
- **Local dev note**: If Cloudinary or Razorpay keys are left empty locally, the server logs `[WARN]` messages and still starts cleanly—only those endpoints fail (`503`) when invoked.

---

## Local Setup & Scripts

Run all commands from the repository root:

```bash
cp .env.example .env
# Fill in MONGO_URI (with /food_delivery_v2), JWT_SECRET (32+ chars), ADMIN_*, and optional Cloudinary/Razorpay keys

npm install
npm run db:indexes   # Builds/syncs all indexes (text, unique email, compound, TTL)
npm run seed:admin   # Creates the admin account from ADMIN_* env vars
npm run seed:demo    # (Optional) Seeds local demo data (blocked in production)
npm run dev          # Starts server with nodemon on http://localhost:5000
```

| Script | Description |
|---|---|
| `npm start` | Start production server (`node src/server.js`) |
| `npm run dev` | Start dev server with auto-reload (`nodemon src/server.js`) |
| `npm run db:indexes` | **REQUIRED once after deploy** — runs `syncIndexes()` on all models and verifies unique `User.email` index |
| `npm run db:cleanup-cancelled` | Safely removes old unpaid `Cancelled` orders (`--dry-run` supported, `--days=90` default, min `7`) |
| `npm run seed:admin` | Create/promote admin account from `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` |
| `npm run seed:demo` | Seed local demo vendors, products, and customers (blocked in `production`) |
| `npm test` | Run full Jest + Supertest + `mongodb-memory-server` + `socket.io-client` test suite (35 tests) |

Import `postman/food-delivery-backend.postman_collection.json` into Postman to test all 34 endpoints.

---

## REQUIRED Post-Deploy Step: `npm run db:indexes`

Because `autoIndex` is explicitly **`false` in production** (preventing costly index builds on every cold start), MongoDB Atlas will **not** create indexes automatically on deploy.

You **must** run this once after your first deploy (and again whenever model indexes change):

```bash
npm run db:indexes
```

Why this is mandatory:
- **Word-level text search (`?search=biryani`)** on vendors and products uses MongoDB `$text` indexes (`vendor_text_search`, `product_text_search`) and will fail without them.
- **Duplicate-email protection** depends on the unique index on `User.email` (explicitly verified by the script).
- **Automatic lockout cleanup** depends on the TTL index on `LoginLockout.expiresAt` (`expireAfterSeconds: 0`).
- **Low Atlas M0 CPU/ops** depends on compound filter/sort indexes across `Product`, `Order`, `Vendor`, and `User`.

---

## Optional Cleanup Script: `npm run db:cleanup-cancelled`

To keep Atlas M0 well below the 512 MB storage ceiling over time, you can periodically purge old **unpaid** (`Pending` or `Failed`) `Cancelled` orders. Paid or Refunded orders are **never** touched.

```bash
# Preview how many orders would be deleted (default: older than 90 days)
npm run db:cleanup-cancelled -- --dry-run

# Delete unpaid Cancelled orders older than 90 days
npm run db:cleanup-cancelled

# Custom retention window (minimum enforced: 7 days)
npm run db:cleanup-cancelled -- --days=60 --dry-run
npm run db:cleanup-cancelled -- --days=60
```

---

## Free-Tier Efficiency & Bandwidth Notes

### Render Free Web Service
- **750 free instance hours/month** are shared across all free web services in a Render account (~1 service running 24/7 = 720–744 hrs/month; running 2 free services simultaneously will exhaust the monthly quota).
- **Sleep after 15 minutes** of inactivity (first request after sleep takes ~30–50 s).
- **Keep-warm setup**: Configure **UptimeRobot** (free) to send an HTTP `GET` every **14 minutes** to `https://<your-render-service>.onrender.com/health` **only**.
- **`/health` is ultra-lightweight**: Mounted before logging, rate limiters, and body parsers, makes **zero DB calls**, and returns `Cache-Control: no-store`.
- **Keep-alive timeouts**: `server.keepAliveTimeout = 65000` and `server.headersTimeout = 66000` prevent intermittent 502 resets behind Render's proxy.

### MongoDB Atlas M0 (Free Tier)
- **512 MB** storage limit and **500** max cluster connections.
- **Connection pool**: Tuned to `maxPoolSize: 5`, `minPoolSize: 0`, `serverSelectionTimeoutMS: 10000`, `socketTimeoutMS: 30000`.
- **Lean & bounded queries**: Read endpoints use `.lean()` and `.select()` projections; list endpoints enforce a hard max limit of `50` (default `20`; public menu default `50`).
- **Dashboard stats**: Computed via a single `$facet` aggregation and cached in memory for **45 seconds**, immediately invalidated on any order/payment/webhook change.
- **Lockout collection**: Small documents auto-purged by MongoDB TTL index (`expiresAt`).

### Bandwidth, Caching & Cloudinary
- **Compression**: Gzip/Brotli enabled globally.
- **HTTP Caching (Addendum B)**:
  - Public catalog (`GET /api/vendors`, `GET /api/vendors/:id`, `GET /api/products/:firmId`): weak `ETag` + `Cache-Control: public, max-age=30, stale-while-revalidate=120` (304 Not Modified on matching `If-None-Match`).
  - Authenticated & admin `GET` endpoints: weak `ETag` + `Cache-Control: private, no-cache`.
  - Mutations (`POST`/`PUT`/`PATCH`/`DELETE`) & `/health`: `Cache-Control: no-store`.
  - CORS exposes `ETag` and `Retry-After` (`Access-Control-Expose-Headers`) so browser clients can read conditional-GET tags and rate-limit delays across origins.
- **Cloudinary**: Incoming uploads are magic-byte validated (JPEG/PNG/WEBP, max 2 MB), resized on upload to max `1200 px` with `quality: auto` and `fetch_format: auto`, and return standard `/image/upload/...` URLs that frontends can transform on the fly (e.g., `w_400`). Old assets are deleted automatically (non-blocking) whenever an image is replaced or a vendor/product is deleted.

---

## Rate Limits, Lockout & Abuse Protection (Addendum C)

Every `429 Too Many Requests` response includes a **`Retry-After`** header (in seconds).

| Scope / Endpoint | Limit | Key | Response |
|---|---|---|---|
| Global `/api/*` *(excl. `/health` & `/api/payment/webhook`)* | 300 req / 15 min | Client IP | `429` + `Retry-After` |
| `POST /api/auth/register` | 5 / hour **and** 20 / day | Client IP | `429` + `Retry-After` |
| `POST /api/auth/login` & `POST /api/admin/auth/login` | 10 / 15 min | Client IP | `429` + `Retry-After` |
| Failed login lockout *(customer & admin login)* | 5 failed attempts / 15 min -> **15 min lockout** | SHA-256 hash of `normalizedEmail \| clientIp` (Mongo `LoginLockout` + TTL) | `429` + `Retry-After` + `"Too many failed attempts. Please try again in 15 minutes."` (same for existing & non-existing emails) |
| `POST /api/orders` | 10 / hour | Authenticated User ID | `429` + `Retry-After` |
| Admin uploads (`POST/PUT /api/admin/vendors`, `/api/admin/products`) | 30 / hour | Authenticated Admin ID | `429` + `Retry-After` |

Additional hardening:
- **Constant-time login**: `bcrypt.compare` always runs (using a dummy hash for unknown emails); `/api/admin/auth/login` returns generic `401 "Invalid email or password"` for both wrong passwords and non-admin accounts (no `403` account-existence leak).
- **Registration checks**: Optional `hp` honeypot (must be empty), optional `formTs` (>= 2 s elapsed), optional Cloudflare Turnstile (`TURNSTILE_SECRET`), password min 8 chars + common-password blocklist (`src/config/commonPasswords.json`), disposable-email blocklist (`src/config/disposableDomains.json`), email lowercase+trim normalization.
- **Payloads**: Hard `100kb` JSON/URL-encoded body limit, `express-mongo-sanitize`, `helmet`, strict CORS (`CLIENT_URL`, `ADMIN_URL`; localhost only in non-production), no request body logging, no stack traces in production.

---

## Realtime (Socket.IO — Addendum A)

Socket.IO runs on the **same HTTP server** (no extra Render service, no MongoDB change streams).

- **Path**: `/socket.io`
- **Transport**: `websocket` only (HTTP long-polling disabled)
- **CORS**: Exact same allowlist as the REST API (`CLIENT_URL`, `ADMIN_URL`)
- **Caps & Protection**:
  - Max **150** concurrent sockets globally
  - Max **3** concurrent sockets per IP
  - Idle sockets disconnected after **2 minutes** without ping/pong
  - All client-emitted events are **ignored** and rate-limited (excessive emitters are disconnected)
  - Graceful shutdown (`SIGINT` / `SIGTERM`) cleanly closes all sockets before closing HTTP/DB

### Rooms (Server-Assigned Only)
| Room | Who Joins | Verification |
|---|---|---|
| `catalog` | Everyone (anonymous, customer, admin) | No token required |
| `user:<userId>` | Logged-in customer (`role: "user"`) | JWT verified + user re-read from MongoDB; own ID only |
| `admin` | Logged-in admin (`role: "admin"`) | JWT verified + `role === "admin"` re-checked in MongoDB |

### Events (ID-Only Payloads)
| Event | Payload | Rooms | Trigger |
|---|---|---|---|
| `catalog:changed` | `{ entity: "vendor"\|"product", action: "created"\|"updated"\|"deleted", id, vendorId?, ts }` | `catalog` | Admin vendor/product create, update, delete (including products removed by vendor delete), availability toggle |
| `order:new` | `{ orderId, ts }` | `admin` | `POST /api/orders` |
| `order:updated` | `{ orderId, status, paymentStatus, ts }` | `user:<id>` & `admin` | Customer cancel / payment-method switch, admin status / mark-paid / refund, payment verify / retry, Razorpay webhook |
| `stats:changed` | `{ ts }` | `admin` | Order/payment mutations (**server-debounced, max 1 per 5 s**) |

### Frontend Connection Example
```javascript
import { io } from 'socket.io-client';

const socket = io(import.meta.env.VITE_API_URL, {
  path: '/socket.io',
  transports: ['websocket'],
  // Optional: omit or pass undefined for anonymous public catalog updates
  auth: token ? { token } : {},
});

socket.on('catalog:changed', ({ entity, action, id, vendorId }) => {
  // Refetch only the affected resource (conditional GET / 304 when unchanged)
});

socket.on('order:updated', ({ orderId, status, paymentStatus }) => {
  // Refresh order details/status in UI
});
```

> **Fallback polling**: If WebSockets are unavailable or disconnected, clients should fall back to **one shared poller** (60 s interval, active only while the browser tab is visible, exponential backoff up to 5 min, stops on logout). Disconnect sockets on hidden tabs/logout to conserve the 150-socket cap.

---

## Verify Client IP on Render (Log-Based Check — No Extra Endpoint)

Because Express uses `trust proxy: 1` and Socket.IO reads the rightmost proxy-appended IP from `x-forwarded-for`, confirm after your first deploy that Render forwards each real user's IP (otherwise every user would share one proxy IP and hit the 3-sockets-per-IP cap).

Do **not** add a temporary debug endpoint. Verify directly via **Render Dashboard -> Logs**:

1. **HTTP `req.ip` check**:
   - Open your Render service's **Logs** tab (`morgan('combined')` logs the resolved `req.ip` as the first column of every access log line).
   - Request `GET https://<your-render-service>.onrender.com/api/vendors` from a laptop on **Wi-Fi**.
   - Request the same URL from a phone on **mobile data (4G/5G, Wi-Fi turned off)**.
   - Confirm the two log entries show **two different public IP addresses** (your Wi-Fi IP and carrier IP), **not** an internal address like `10.x.x.x` or `127.0.0.1`.
2. **Socket.IO per-IP cap check**:
   - Open 3 tabs of your frontend on Wi-Fi -> confirm all 3 establish WebSocket connections cleanly in DevTools (`Network -> WS`).
   - Open a 4th tab on the same Wi-Fi -> confirm it receives `connect_error` (`Too many connections from this IP`).
   - While those 3 Wi-Fi tabs remain open, open 1 tab on mobile data -> confirm it **connects cleanly**.

---

## Known Limits & Design Notes

1. **Online Refunds Are DB-Only**: `PATCH /api/admin/orders/:id/refund` records `paymentStatus: "Refunded"` and `refundReason` in MongoDB, but does **not** automatically call Razorpay's Refunds API. Trigger the actual refund in the **Razorpay Dashboard**, then mark it refunded in Admin.
2. **Dashboard `ordersByDay` Uses UTC Calendar Days**: 7-day / 30-day chart buckets in `GET /api/admin/dashboard/stats` group by UTC dates (`YYYY-MM-DD`). Late-night IST orders (`00:00`–`05:30` IST) fall into the previous UTC day.
3. **Lockout Is Per Email + IP**: `LoginLockout` hashes `normalizedEmail | clientIp` so an attacker on another network cannot lock a legitimate user out of their account. Users sharing the exact same NAT IP (e.g., same office/campus Wi-Fi) share a lockout bucket for the same email.
4. **Single-Instance In-Memory State**: IP rate limits, 45 s dashboard stats cache, and Socket.IO rooms live in-process (designed for 1 free Render instance) and reset on deploy/restart.
5. **Fees Authority**: Delivery fee (`Rs 40`, free when `subtotal >= 299`) and GST (`5%`, rounded to 2 decimal places) live in `src/config/fees.js`.

---

## Production Deployment Guide (Render + Atlas M0 + Razorpay + Vercel)

1. **MongoDB Atlas M0**:
   - Create an M0 cluster, a `readWrite` DB user for `food_delivery_v2`, and allow `0.0.0.0/0` under Network Access (for Render's dynamic outbound IPs).
   - Set `MONGO_URI` with `/food_delivery_v2`.
2. **Render Web Service**:
   - Connect your GitHub repository directly at the repo root (no subdirectory needed).
   - Configure: **Runtime**: `Node` (18+), **Build Command**: `npm install`, **Start Command**: `npm start`, **Health Check Path**: `/health`.
   - Set all required environment variables (`NODE_ENV=production`, `MONGO_URI`, `JWT_SECRET` >= 32 chars, `JWT_EXPIRES_IN=1d`, `ADMIN_JWT_EXPIRES_IN=8h`, exact `CLIENT_URL` and `ADMIN_URL` with no trailing slash, `RAZORPAY_*`, `CLOUDINARY_*`, `ADMIN_*`, optional `TURNSTILE_SECRET`).
3. **Run One-Time Post-Deploy Commands** (via Render Shell or locally against Atlas `MONGO_URI`):
   ```bash
   npm run db:indexes
   npm run seed:admin
   ```
4. **Configure Razorpay Webhook**:
   - Point `https://<your-render-service>.onrender.com/api/payment/webhook` to `payment.captured` and `payment.failed` with `RAZORPAY_WEBHOOK_SECRET`.
5. **Configure UptimeRobot**:
   - Monitor `GET https://<your-render-service>.onrender.com/health` every **14 minutes** (never ping `/api/*` endpoints).
6. **Connect Frontends on Vercel**:
   - Set `VITE_API_URL=https://<your-render-service>.onrender.com`, `VITE_USE_MOCK=false`, plus `VITE_RAZORPAY_KEY_ID` (and optional `VITE_TURNSTILE_SITE_KEY`) on Customer app, then redeploy.
7. **Verify Client IP on Render**: Follow the log-based check above before inviting users.
