# Sutar Solutions backend

The API behind the Sutar Solutions website and admin panel (`../ss-frontend`). It saves enquiries,
estimates, quotations, jobs, referrals and settings in Postgres, sends the WhatsApp and email messages,
and signs the owner in.

Built with Express, TypeScript, Prisma and Postgres, the same stack as Aarunya.

## How it fits together

- **The website**, for visitors and customers: estimates, enquiries, service requests and referral
  codes go to `/api/public/*`. Each customer's private page (`/q/<token>`) loads and acts through
  their link only, so they see their own records and nothing else. Public answers never include
  costs, owner notes or other customers' phone numbers.
- **The admin panel**, after sign-in: it loads everything once (`GET /api/admin/state`) and runs
  the same actions as the preview. Changes are sent in batches (`POST /api/admin/sync`), and the
  panel checks for new enquiries every 30 seconds and whenever the tab comes back into focus
  (`GET /api/admin/changes`).
- **Messages**: every customer or owner message is saved as a notice. The server sends the new ones
  on WhatsApp or by email, and marks each one `sent` or `failed`. If WhatsApp is not set up, notices
  are marked `failed` and the admin panel opens WhatsApp with the text instead, as in the preview.
- **Shared code**: the price calculator, CCTV package rules, referral rules, message texts and types
  are copied from the frontend into `src/shared/`, so both sides price and word things the same way. Edit them in
  `ss-frontend`, then run `npm run sync-shared`.

## Run it locally

You need Node 20+ and a Postgres database. Docker is the easiest way to get Postgres:

```bash
npm install
cp .env.example .env        # then fill in JWT_SECRET and ADMIN_PASSWORD at least
npm run db:up               # Postgres in Docker, on port 5433
npm run db:deploy           # creates the tables
npm run dev                 # API on http://localhost:4000
```

Then, in `../ss-frontend`, create `.env.local` with `VITE_API_URL=http://localhost:4000` and run
`npm run dev`. Open `http://localhost:5173/admin`, sign in, and choose how to set up the empty
database:

- **Start fresh**: saves the website content, prices and settings, with no customer records.
  Use this for the real launch.
- **Start with practice records**: also adds the made-up enquiries, quotations and jobs from the
  preview, to try things on.

Without `VITE_API_URL` the frontend stays a preview that runs on sample data in the browser.

## Settings

Everything is in `.env.example`, with notes. You need these at least:

| Setting | What it is |
|---|---|
| `DATABASE_URL`, `DIRECT_URL` | Postgres. On Neon or Supabase, the pooled and the direct address. The database must be UTF-8 (hosted ones always are). |
| `JWT_SECRET` | A long random string that signs admin sign-ins (30 days). |
| `CORS_ORIGINS` | The website addresses allowed to call the API. |
| `SITE_URL` | The public website, used in links inside messages. |
| `ADMIN_PASSWORD` and/or `GOOGLE_CLIENT_ID` + `ADMIN_EMAILS` | How the owner signs in. |

WhatsApp, email (Brevo) and photo uploads (Cloudinary) each switch on when their keys are set.

### Google sign-in

1. Google Cloud console → APIs & Services → Credentials → Create credentials → OAuth client ID →
   **Web application**.
2. Under **Authorised JavaScript origins**, add the website address (and `http://localhost:5173`
   for local work).
3. Put the client ID in `GOOGLE_CLIENT_ID`, and the allowed accounts in `ADMIN_EMAILS`.

### WhatsApp (Meta Cloud API)

1. In Meta for Developers, create an app with WhatsApp, add the business phone number, and create a
   permanent access token. Put the token and the phone number ID in `WHATSAPP_TOKEN` and
   `WHATSAPP_PHONE_NUMBER_ID`.
2. WhatsApp only allows free text within 24 hours of the customer's last message. To reach people
   at any time, create a **Utility** template with one variable, and put its name in
   `WHATSAPP_TEMPLATE`. Meta does not allow a variable at the very start or end, so for example:

   > Update from Sutar Solutions: {{1}} Reply to this message if you have any questions.

   The server puts the whole message into `{{1}}`, with line breaks turned into " · ".
3. Messages to the owner use the same route, so `Owner WhatsApp` in Admin → Settings must be a
   number that can receive them.

### Photos (Cloudinary)

With the Cloudinary keys set, photos picked in the admin panel go straight from the browser to
Cloudinary (the server only signs the upload), and customers' photos on service requests are
checked and stored by the server. Without them, an admin photo upload shows "Photo uploads are not
set up yet", and customer photos are kept in the database (up to about 2 MB each).

## Put it online

The simplest set-up is **Vercel** for both the website and the API, with **Neon** for Postgres:

1. Create a Neon database. Copy the pooled address to `DATABASE_URL` and the direct one to
   `DIRECT_URL`.
2. Import `ss-backend` into Vercel as its own project and add the settings. `vercel.json` runs the
   migrations on each deploy, serves the API from `api/index.ts`, and calls the daily summary at
   9:00 IST (set `CRON_SECRET` so only Vercel can call it).
3. Import `ss-frontend` as a second project, with `VITE_API_URL` set to the API's address.
4. Add the website's address to `CORS_ORIGINS` and `SITE_URL` on the API, and redeploy it.

Render or Railway work too: build with `npm run build`, start with `npm run start:prod` (it runs the
migrations first). Call `GET /api/cron/daily` with `Authorization: Bearer <CRON_SECRET>` once a day
for the daily summary.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Runs the API and restarts it when a file changes |
| `npm run build` / `npm start` | Compiles to `dist/`, then runs it |
| `npm run typecheck` | Checks the types |
| `npm test` | API checks that need no database |
| `npm run sync-shared` | Copies the shared code from `ss-frontend` |
| `npm run db:up` / `db:down` | Starts or stops the local Postgres in Docker |
| `npm run db:migrate` | Makes a new migration after changing `prisma/schema.prisma` |
| `npm run db:deploy` | Applies the migrations |
| `npm run db:studio` | Opens a browser view of the tables |

## Where things are

```
api/index.ts          the Vercel entry point
prisma/               the tables and their migrations
src/app.ts            the Express app: security headers, CORS, routes, errors
src/server.ts         runs the app locally or on Render
src/config/env.ts     the settings, checked when the server starts
src/routes/           public.ts (website), admin.ts (sign-in, admin, cron)
src/services/         site.ts (what visitors and customers do), admin.ts (sync, set-up, summary)
src/lib/              database access, sign-in, WhatsApp and email, uploads
src/shared/           copied from the frontend: do not edit here
```

### How the data is stored

Records are stored the way the frontend uses them, as JSON in one `Item` table (collection + id),
with indexed columns for the lookups the website needs: the customer's link, their phone number,
and referral codes. Settings, prices, service areas and website content are documents in the
`Doc` table. Numbers for references (`SS-2026-0001`, quotations, invoices) come from the `Counter`
table, which only counts up, so two people can never get the same number.
# ss-backend
