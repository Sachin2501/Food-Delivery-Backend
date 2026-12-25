# Food Delivery Backend (`API_CONTRACT.md` v1.1 + Addendum v1.2)

Render-ready **Node.js 18+ / Express / MongoDB Atlas M0 (Mongoose) / Socket.IO** backend written in **100% plain CommonJS JavaScript** serving both the **Customer Website** and **Admin Dashboard**, tuned for free-tier reliability, low bandwidth, hardened abuse protection, and zero-shell production startup.

---

## Tech Stack
- **Runtime & Framework**: Node.js 18+, Express 4 (CommonJS `.js`)
- **Database**: MongoDB Atlas M0 (`food_delivery_v2`) via Mongoose (`maxPoolSize: 5`, `autoIndex: false` in production) + raw MongoDB driver (`getDB()`) for automatic production index synchronization
- **Realtime**: Socket.IO 4 on the same HTTP server (`websocket` transport only, ID-only payloads, no change streams)
- **Auth & Security**: JWT (`jsonwebtoken`, HS256 pinned + `tokenVersion` revocation), `bcryptjs`, `helmet`, strict `cors`, `express-rate-limit`, MongoDB TTL lockout (`LoginLockout`), `express-mongo-sanitize`, `joi`, `compression`, `morgan`, upload magic-byte checks, optional Cloudflare Turnstile
- **Uploads & Payments**: `multer` (memory storage only) + `cloudinary` (1200 px max, `q_auto`, `f_auto`, auto-cleanup on replace/delete), `razorpay` (HMAC-SHA256 verification & raw-body webhooks)

---

## Folder Structure

```text
.
├── .env.example                 # Local-only env variable template (gitignored; untracked)
├── .gitignore                   # Ignores node_modules, .env*, .env.example, coverage, logs, .DS_Store
├── README.md                    # Setup, startup automation, free-tier notes, realtime & deploy guide
├── package.json                 # Dependencies, Node 18+ engine, npm scripts
├── package-lock.json            # Deterministic npm lockfile
└── src/
    ├── app.js                   # Express app, security middleware, CORS, routes
    ├── server.js                # HTTP/Socket.IO server, prod auto-setup, graceful shutdown
    ├── config/
    │   ├── cloudinary.js        # Cloudinary upload (1200px, q_auto, f_auto) & delete
    │   ├── commonPasswords.json # Common-password blocklist for registration
    │   ├── cors.js              # Shared CORS allowlist for REST API & Socket.IO
    │   ├── db.js                # Atlas M0 Mongoose pool config + getDB() raw driver helper
    │   ├── disposableDomains.json # Disposable email domain blocklist
    │   ├── env.js               # Env loader & production JWT_SECRET validation
    │   ├── fees.js              # Delivery fee & GST constants
    │   └── razorpay.js          # Razorpay client factory
    ├── controllers/
    │   ├── adminController.js   # Dashboard $facet stats (cached 45s), payments, users
    │   ├── authController.js    # Register/login, change-password, Turnstile, lockout, tokens
    │   ├── orderController.js   # Server-priced orders, status lifecycle, refunds
    │   ├── paymentController.js # Razorpay verify, retry, raw-body webhooks
    │   ├── productController.js # Public menu & admin product CRUD + text search
    │   └── vendorController.js  # Public & admin vendor CRUD + text search
    ├── middleware/
    │   ├── auth.js              # HS256 JWT verify, tokenVersion check, adminOnly & adminTokenOnly
    │   ├── cacheControl.js      # Addendum B Cache-Control headers
    │   ├── errorHandler.js      # Safe error formatting (no body logs / prod stacks)
    │   ├── idempotency.js       # Order Idempotency-Key deduplication
    │   ├── rateLimiter.js       # Addendum C IP/user/admin rate limiters + Retry-After
    │   ├── upload.js            # Multer memory storage + JPEG/PNG/WEBP magic bytes
    │   └── validate.js          # Joi validation, ObjectId & search sanitizers
    ├── models/
    │   ├── LoginLockout.js      # Email+IP SHA-256 lockout records with TTL index
    │   ├── Order.js             # Orders + compound/partial indexes
    │   ├── Product.js           # Menu items + compound & $text search indexes
    │   ├── User.js              # Users + unique email, hidden tokenVersion & passwordChangedAt
    │   └── Vendor.js            # Restaurants + $text search & sort indexes
    ├── realtime/
    │   └── index.js             # Socket.IO server, room/tokenVersion auth, user disconnect & emitters
    ├── routes/
    │   ├── authRoutes.js
    │   ├── orderRoutes.js
    │   ├── paymentRoutes.js
    │   ├── productRoutes.js
    │   ├── vendorRoutes.js
    │   └── admin/               # Admin auth, dashboard, vendors, products, orders, payments, users
    ├── scripts/
    │   ├── cleanupCancelledOrders.js # Optional old unpaid Cancelled order cleanup
    │   ├── createIndexes.js     # Raw-driver index sync & unique email verification (auto-runs in prod)
    │   └── testEmail.js         # Sends a test email via configured provider (npm run email:test)
    ├── seed/
    │   └── seedAdmin.js         # Idempotent admin creator/promoter from ADMIN_* env vars (auto-runs in prod)
    └── utils/
        ├── apiResponse.js       # Unified response envelope & pagination helpers
        ├── asyncHandler.js      # Async Express error wrapper
        ├── email.js             # Zero-dependency Brevo / Resend HTTP API email helper
        ├── loginLockout.js      # Email+IP lockout counter & hash helpers
        ├── orderPricing.js      # Server-side subtotal, delivery fee & GST math
        └── statsCache.js        # 45 s in-memory dashboard stats cache
```

---

## Environment Variables (Names Only)

Configure `.env` locally (never commit `.env`; `.env.example` is also excluded via `.gitignore` and kept locally for reference):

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
| `ADMIN_EMAIL` | Seeded admin login email (used by auto-seed in production & `npm run seed:admin`) |
| `ADMIN_PASSWORD` | Seeded admin password (min 6 chars required; 8+ recommended) |
| `ADMIN_NAME` | Seeded admin display name (used by auto-seed in production & `npm run seed:admin`) |
| `EMAIL_PROVIDER` | *(Optional)* Email provider for password resets (`brevo` default, or `resend`) |
| `EMAIL_API_KEY` | *(Optional)* API key for your configured email provider (Brevo or Resend) |
| `EMAIL_FROM` | *(Optional)* Verified sender email address (e.g. `noreply@yourdomain.com`) |
| `EMAIL_FROM_NAME` | *(Optional)* Sender display name (default `Food Delivery`) |
| `PASSWORD_RESET_TOKEN_TTL_MIN` | *(Optional)* Password reset token lifetime in minutes (default `30`, clamped `5`–`60`) |
| `TEST_EMAIL_TO` | *(Optional)* Recipient email address used by `npm run email:test` |
| `TURNSTILE_SECRET` | *(Optional)* Cloudflare Turnstile secret key for server-side registration & forgot-password verification |
| `CANCELLED_RETENTION_DAYS` | *(Optional)* Default retention window for `npm run db:cleanup-cancelled` (default `90`, min `7`) |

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
npm run db:indexes   # Optional locally: builds/verifies all indexes via raw MongoDB driver
npm run seed:admin   # Optional locally: creates/promotes the admin account from ADMIN_* env vars
npm run dev          # Starts server with nodemon on http://localhost:5000
```

| Script | Description |
|---|---|
| `npm start` | Start production server (`node src/server.js`; auto-runs index sync & admin seed when `NODE_ENV=production`) |
| `npm run dev` | Start dev server with auto-reload (`nodemon src/server.js`) |
| `npm run db:indexes` | Manually run `src/scripts/createIndexes.js` to create all collection indexes and verify unique `users.email` |
| `npm run seed:admin` | Manually create/promote the admin account from `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` |
| `npm run email:test` | Sends a test email to `TEST_EMAIL_TO` using the configured provider (`brevo`/`resend`) and prints success or safe error details |
| `npm run db:cleanup-cancelled` | Safely removes old unpaid `Cancelled` orders (`--dry-run` supported, `--days=90` default, min `7`) |

---

## Automatic Production Startup Setup

When `NODE_ENV=production`, `src/server.js` automatically runs database setup right after `connectDB()` and before opening the HTTP/Socket.IO server—**no manual Render Shell commands are required after deploy**.

Startup sequence and logs:
1. `🔧 Running production startup setup...`
2. `syncAllIndexes()` (`src/scripts/createIndexes.js`) uses the raw MongoDB driver via `getDB()` (`mongoose.connection.db`) to idempotently create all required indexes and verify the unique `users.email` index:
   - `users`: unique `email`, `username`, `role`, `createdAt` desc, partial `passwordResetTokenHash`
   - `vendors`: `createdAt` desc, `region`, `firmName`, `area`, text search (`firmName`, `area`, `region`)
   - `products`: `vendorId+category`, `vendorId+isAvailable`, `vendorId+createdAt` desc, `createdAt` desc, text search (`productName`, `description`)
   - `orders`: `user+createdAt`, `restaurant+status`, `status`, `paymentStatus`, `paymentMethod+createdAt`, `createdAt`, partial `razorpayOrderId`, `items.productId+status`, `address.phone`, unique partial `user+idempotencyKey`
   - `loginlockouts`: unique `keyHash`, TTL `expiresAt` (`expireAfterSeconds: 0` for 900 s lockouts)
   -> Logs `✅ Indexes created/verified`
3. `seedAdmin()` (`src/seed/seedAdmin.js`) idempotently creates the admin user from `ADMIN_EMAIL`, `ADMIN_PASSWORD` (min 6 chars), and `ADMIN_NAME`, or promotes an existing user if their role is not yet `admin` -> Logs `✅ Admin user seeded/verified`
4. Wrapped in a non-fatal `try/catch` (`⚠️ Startup setup warning (non-fatal): ...`) so transient warnings never block the web server from starting.

`npm run db:indexes` and `npm run seed:admin` remain available as manual CLI commands whenever needed.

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
- **Connection pool**: Tuned to `maxPoolSize: 5`, `minPoolSize: 0`, `serverSelectionTimeoutMS: 10000`, `socketTimeoutMS: 30000` (`autoIndex: false` in production; indexes managed cleanly by `createIndexes.js`).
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
| `POST /api/auth/change-password` & `POST /api/admin/change-password` | 5 / hour | Authenticated User ID | `429` + `Retry-After` |
| `POST /api/auth/forgot-password` & `POST /api/admin/forgot-password` | 3 / hour **and** 3 / hour | Client IP **and** hashed email | `429` + `Retry-After` |
| `POST /api/auth/reset-password` & `POST /api/admin/reset-password` | 5 / 15 min | Client IP | `429` + `Retry-After` |
| Failed login lockout *(customer & admin login / change-password)* | 5 failed attempts / 15 min -> **15 min lockout** | SHA-256 hash of `normalizedEmail \| clientIp` (Mongo `LoginLockout` + TTL) | `429` + `Retry-After` + `"Too many failed attempts. Please try again in 15 minutes."` (same for existing & non-existing emails) |
| `POST /api/orders` | 10 / hour | Authenticated User ID | `429` + `Retry-After` |
| Admin uploads (`POST/PUT /api/admin/vendors`, `/api/admin/products`) | 30 / hour | Authenticated Admin ID | `429` + `Retry-After` |

Additional hardening:
- **Constant-time login & password change**: `bcrypt.compare` always runs (using a dummy hash for unknown/missing accounts); `/api/admin/auth/login` and `/api/admin/change-password` return generic `401 "Invalid email or password"` for wrong passwords and non-admin accounts (no `403` account-existence/role leak).
- **Session invalidation on password change/reset**: Both change-password and reset-password enforce 8–72 UTF-8 bytes + letters & numbers + common-password/email checks, increment `User.tokenVersion` and set `passwordChangedAt`, immediately disconnect active Socket.IO sessions for that user, send a best-effort confirmation email, and invalidate all previously issued HS256-pinned JWTs (`401`).
- **Response headers**: `helmet({ referrerPolicy: { policy: 'no-referrer' } })` ensures `Referrer-Policy: no-referrer` on all responses so reset URLs/tokens are never leaked in `Referer` headers.
- **Registration checks**: Optional `hp` honeypot (must be empty), optional `formTs` (>= 2 s elapsed), optional Cloudflare Turnstile (`TURNSTILE_SECRET`), password min 8 chars + common-password blocklist (`src/config/commonPasswords.json`), disposable-email blocklist (`src/config/disposableDomains.json`), email lowercase+trim normalization.
- **Payloads**: Hard `100kb` JSON/URL-encoded body limit, `express-mongo-sanitize`, `helmet`, strict CORS (`CLIENT_URL`, `ADMIN_URL`; localhost only in non-production), no request body/token/password/link logging, no stack traces in production.

---

## Password Management & Session Invalidation

| Endpoint | Auth | Body | Success Response (`200`) |
|---|---|---|---|
| `POST /api/auth/forgot-password` | Public (`3/hr` per IP & per email) | `{ email, hp?, formTs?, turnstileToken? }` | `{}` with generic message (always `200`; only sends mail if `role === "user"`) |
| `POST /api/auth/reset-password` | Public (`passwordResetRateLimiter`) | `{ token, newPassword }` | `{}` (forces fresh login; revokes all existing sessions + confirmation email) |
| `POST /api/admin/forgot-password` | Public (`3/hr` per IP & per email) | `{ email, hp?, formTs?, turnstileToken? }` | `{}` with generic message (only sends mail if `role === "admin"`) |
| `POST /api/admin/reset-password` | Public (`passwordResetRateLimiter`) | `{ token, newPassword }` | `{}` (only resets `role: "admin"` accounts; generic `400` otherwise + confirmation email) |
| `POST /api/auth/change-password` | Bearer JWT (`protect` + `5/hr` per user) | `{ currentPassword, newPassword }` | `{ token, user }` (keeps `ADMIN_JWT_EXPIRES_IN` if called by an admin + confirmation email) |
| `POST /api/admin/change-password` | Bearer JWT (`protect` + `adminTokenOnly` + `5/hr` per user) | `{ currentPassword, newPassword }` | `{ token, admin }` (generic `401` for non-admin tokens + confirmation email) |

Behavior & validation:
- Reset tokens are 32 random bytes (`64` hex chars), stored only as SHA-256 hashes (`User.passwordResetTokenHash`), expire after `PASSWORD_RESET_TOKEN_TTL_MIN` (default **`30` min**), overwrite any older reset token, and are atomically cleared on first use so concurrent replays cannot reuse a token.
- Reset links use the query form **`${CLIENT_URL}/reset-password?token=<token>`** (or `${ADMIN_URL}/reset-password?token=<token>` for admin) so links survive email click tracking and never lose URL fragments. *(Client note: the frontend should accept **both** query `?token=` and fragment `#token=` for full backwards compatibility.)*
- Password rules for change-password and reset-password: `8`–`128` chars, `<= 72` UTF-8 bytes, **must contain both letters and numbers**, different from `currentPassword` (on change), not in `src/config/commonPasswords.json`, and not equal to the user's email.
- Both change-password and reset-password atomically update `passwordHash`, set `passwordChangedAt`, increment `tokenVersion`, clear any active `LoginLockout`, disconnect active Socket.IO sessions (`disconnectUserSockets`), and send a best-effort confirmation email.

---

## Email setup (Brevo)

This backend uses Brevo's **HTTPS transactional API** (`POST https://api.brevo.com/v3/smtp/email`)—no SMTP ports or extra npm dependencies are required. It uses an **8-second `AbortController` timeout** and **1 automatic retry** on network errors, timeouts, or `5xx` responses.

1. **Verify your sender in Brevo**:
   - Go to **Brevo Dashboard -> Senders, Domains & Dedicated IPs -> Senders**.
   - Add and verify the exact email address you will set in `EMAIL_FROM` (or verify your domain with SPF/DKIM records for best inbox deliverability).
2. **Create a v3 API key**:
   - Go to **SMTP & API -> API Keys -> Generate a new API key**.
   - Copy the key and store it only as `EMAIL_API_KEY` in `.env` / Render (never commit it).
3. **Disable Authorised IPs restriction**:
   - Go to **Security -> Authorised IPs** in Brevo and **disable IP restriction** (or note that Render Free Tier outbound IPs change dynamically and will otherwise get blocked with `401`).
4. **Disable click tracking for transactional emails**:
   - In Brevo transactional settings, **disable click tracking** so Brevo does not rewrite/wrap `/reset-password?token=...` links.
   - As an extra safeguard, this backend already uses query strings (`?token=`) rather than URL fragments (`#token=`), and the frontend accepts both.
5. **Configure environment variables**:
   ```env
   EMAIL_PROVIDER=brevo
   EMAIL_API_KEY=<your-brevo-v3-api-key>
   EMAIL_FROM=noreply@yourdomain.com
   EMAIL_FROM_NAME=Food Delivery
   PASSWORD_RESET_TOKEN_TTL_MIN=30
   TEST_EMAIL_TO=you@example.com
   ```
   *(If `EMAIL_PROVIDER=brevo` and `EMAIL_API_KEY` or `EMAIL_FROM` is missing on startup, the server logs a non-fatal warning and keeps running.)*
6. **Verify from Render Shell (or locally)**:
   ```bash
   npm run email:test
   ```
   Prints either `Success! Test email accepted by brevo (HTTP 201)` or the safe Brevo error (`HTTP status`, `code`, `message`) without exposing secrets.
7. **Reading Brevo transactional logs**:
   - Open **Brevo Dashboard -> Transactional -> Logs** (or **Statistics**) to inspect statuses (`Sent`, `Delivered`, `Hard bounce`, `Soft bounce`, `Blocked`, `Deferred`) and error reasons.
   - On the server side, failed sends log only concise lines like `[WARN] Failed to send password reset email: HTTP 401 code=unauthorized message=...` (never tokens, reset links, API keys, or email bodies).
8. **Free daily limit note**:
   - Brevo's free tier includes **300 transactional emails/day**. Combined with the `3/hour` per-IP and per-email forgot-password limits, this prevents accidental quota exhaustion.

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
| `user:<userId>` | Logged-in customer (`role: "user"`) | HS256 JWT + `tokenVersion` verified + user re-read from MongoDB; own ID only |
| `admin` | Logged-in admin (`role: "admin"`) | HS256 JWT + `tokenVersion` verified + `role === "admin"` re-checked in MongoDB |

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
   - Set all required environment variables (`NODE_ENV=production`, `MONGO_URI`, `JWT_SECRET` >= 32 chars, `JWT_EXPIRES_IN=1d`, `ADMIN_JWT_EXPIRES_IN=8h`, exact `CLIENT_URL` and `ADMIN_URL` with no trailing slash, `RAZORPAY_*`, `CLOUDINARY_*`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME`, optional `TURNSTILE_SECRET`).
3. **Automatic Index & Admin Setup**:
   - On startup with `NODE_ENV=production`, `npm start` automatically runs index creation (`createIndexes.js`) and admin seeding (`seedAdmin.js`)—no manual Render Shell commands needed.
   - Check Render **Logs** after deploy to confirm:
     `🔧 Running production startup setup...` -> `✅ Indexes created/verified` -> `✅ Admin user seeded/verified`.
4. **Configure Razorpay Webhook**:
   - Point `https://<your-render-service>.onrender.com/api/payment/webhook` to `payment.captured` and `payment.failed` with `RAZORPAY_WEBHOOK_SECRET`.
5. **Configure UptimeRobot**:
   - Monitor `GET https://<your-render-service>.onrender.com/health` every **14 minutes** (never ping `/api/*` endpoints).
6. **Connect Frontends on Vercel**:
   - Set `VITE_API_URL=https://<your-render-service>.onrender.com`, `VITE_USE_MOCK=false`, plus `VITE_RAZORPAY_KEY_ID` (and optional `VITE_TURNSTILE_SITE_KEY`) on Customer app, then redeploy.
7. **Verify Client IP on Render**: Follow the log-based check above before inviting users.
