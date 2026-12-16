# Meridian API

NestJS API for Meridian. It does not serve the web UI. Bookings, inbox, and the agent tools live here.

Without `DATABASE_URL`, local runs use an embedded PGlite database in `.pglite` and apply `migrations/`. With `DATABASE_URL`, the API uses PostgreSQL. `cursor-app.json` asks the host for that database when this project is deployed on its own.

## Local PostgreSQL

Install PostgreSQL 16 or newer, then from this folder:

```bash
cp .env.example .env
npm install
npm run db:create
```

That creates one database named `meridian`, one login `meridian`, and applies `migrations/` into the `public` schema. The connection string is:

```text
postgres://meridian:meridian@127.0.0.1:5432/meridian
```

Start the API with that variable exported. Leave `DATABASE_URL` unset only when you want the embedded PGlite file instead.

```bash
export DATABASE_URL=postgres://meridian:meridian@127.0.0.1:5432/meridian
npm run dev
```

On Ubuntu, if `psql` is missing: `sudo apt install postgresql`. On macOS: `brew install postgresql@16` and start the service. In pgAdmin or any other client, the same two statements are enough, then run `npm run db:migrate`:

```sql
create role meridian login password 'meridian';
create database meridian owner meridian;
```

## Tenancy

Keep every tenant in this one database and in the `public` schema. A clinic, hotel, or gym is a row in `tenants`. Business tables already carry `tenant_id`. A manager or receptionist account is tied to one tenant, and the API refuses every other workspace. The super admin account can read every tenant and every customer. Admin setup for a new workspace is stored on `tenants.setup`. A clinic starts as patients and doctors. A gym starts as customers, coaches, and personal trainers. `GET /api/tenants` returns those names, `POST /api/tenants` saves them with the workspace, and `PATCH /api/tenants/:tenantId/setup` updates them.

A schema per tenant is a later option for one customer who needs a hard boundary, not the layout for every workspace. Separate schemas mean every migration runs once per tenant, pooled connections must switch `search_path`, and the owner’s view across their workspaces becomes a union. If a contract later requires isolation, give that customer their own database and point one deployment at it. The tables stay the same.

## Cloud later

Use the same database shape on a managed Postgres service. Set `DATABASE_URL` to that instance and run `npm run db:migrate`. Do not create a schema per tenant there either, until a specific customer needs a separate database.

## Run

```bash
npm install
npm run dev
```

The API listens on port 4178. Health check: `GET /api/health`.

```bash
npm test
npm run build
npm start
```

Set `PORT` if 4178 is taken. In production the process listens on `0.0.0.0` and requires `DATABASE_URL`.

## AI mode

If `GEMINI_API_KEY` is unset, playground turns use demo mode. Demo replies call the same tools and database as Gemini and are labelled in the UI. Set `GEMINI_MODEL` to override `gemini-2.5-flash`.

Every resource record includes its description, timing, breaks, leave, other details, services, prices, and extra fields. The desk agent and the voice receptionist read that record. A blank timing day follows the business hours. A day can list more than one break. Every listed break, a leave date, and a disabled resource are not offered. The agent books, reschedules, and cancels through those rules, and hands the conversation to staff when it cannot finish.

The voice receptionist uses Gemini Live on the `/voice` socket namespace. It needs the same `GEMINI_API_KEY`. Optional: `GEMINI_LIVE_MODEL` (default `gemini-4-live`) and `GEMINI_LIVE_VOICE` (default `Kore`). The key is never sent to the browser.

## Identity

Local requests without a Cursor identity header use the simulated viewer in `cursor/identity.dev.js`. A published app does not read that file.

The web app should call this API on the same origin (the Vite dev server proxies `/api` and `/socket.io`). State-changing requests from another site are refused.
