# Meridian API

NestJS API for Meridian. It does not serve the web UI. Bookings, inbox, and the agent tools live here.

Without `DATABASE_URL`, local runs use an embedded PGlite database in `.pglite` and apply `migrations/`. With `DATABASE_URL`, the API uses PostgreSQL. `cursor-app.json` asks the host for that database when this project is deployed on its own.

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

## Identity

Local requests without a Cursor identity header use the simulated viewer in `cursor/identity.dev.js`. A published app does not read that file.

The web app should call this API on the same origin (the Vite dev server proxies `/api` and `/socket.io`). State-changing requests from another site are refused.
# RESPBK
