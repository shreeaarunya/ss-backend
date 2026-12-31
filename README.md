# Sutar Solutions backend

The API behind the Sutar Solutions website and admin panel (`../ss-frontend`). It saves enquiries,
estimates, quotations, jobs, referrals and settings in Postgres, sends the WhatsApp and email messages,
and signs the owner in.

Built with Express, TypeScript, Prisma and Postgres. Live on Railway, with the database on Neon and the
website on Vercel.

## How it fits together

- **The website**, for visitors and customers: estimates, enquiries, service requests and referral
  codes go to `/api/public/*`. Each customer's private page (`/q/<token>`) loads and acts through
  their link only, so they see their own records and nothing else. Public answers never include
  costs, owner notes or other customers' phone numbers.
- **The admin panel**, after sign-in with the password: it loads everything once
  (`GET /api/admin/state`) and runs the same actions as the preview. Changes are sent in batches
  (`POST /api/admin/sync`), and the panel checks for new enquiries every 30 seconds and whenever the
  tab comes back into focus (`GET /api/admin/changes`).
- **Messages**: every message to the owner, a customer or a technician is saved as a notice with how far
  it got (`sending`, `sent`, `delivered`, `read`, `failed`, `off`). See below.
- **Shared code**: the price calculator, CCTV package rules, referral rules, message texts and types
  are copied from the frontend into `src/shared/`, so both sides price and word things the same way.
  Edit them in `ss-frontend`, then run `npm run sync-shared`.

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
`npm run dev`. Open `http://localhost:5173/admin`, sign in, and press **Set up the website**. That saves
the website texts, prices and settings, without any made-up customers, jobs or reviews.

Without `VITE_API_URL` the frontend stays a preview that runs on sample data in the browser.

## Settings

Everything is in `.env.example`, with notes. The server does not start without these:

| Setting | What it is |
|---|---|
| `DATABASE_URL`, `DIRECT_URL` | Postgres. On Neon, the pooled and the direct address. |
| `JWT_SECRET` | A long random string that signs the owner's sign-in (30 days). |

`ADMIN_PASSWORD` (sign-in), `CORS_ORIGINS` (websites that may call the API) and `SITE_URL` (links inside
messages) belong to every live set-up too. Email, WhatsApp and photo uploads each switch on when their keys
are set; Admin → Settings → Email and WhatsApp shows what is missing, tests each one, and explains errors.

### Who gets a message, and how

One rule decides this, `route` in `src/shared/lib/messages.ts`:

- WhatsApp works (number connected, customer messages approved): it sends, and enquiries also go by email.
- WhatsApp does not work yet: **email sends everything WhatsApp would have sent**, to the owner, the
  customers and the technicians. Nothing needs to be switched over later.
- WhatsApp refuses a single message, for example because the number is not on WhatsApp: that person gets the
  email instead.
- Nobody knows an email address: the message waits in Admin → Alerts, with a button to send it from the
  owner's own WhatsApp.

The morning plan for the day goes out at the time set in Admin → Settings (Goa time). The server keeps that
timer itself, so its host must not put it to sleep.

### Email (Brevo)

1. Make a Brevo account with the business address, and confirm that address under **Senders**.
2. Make an API key (Settings → SMTP & API) for `BREVO_API_KEY`, and put the confirmed address in `EMAIL_FROM`.
3. Settings → Security → Authorized IPs: deactivate blocking. The server's address is not fixed, and Brevo
   would otherwise start to refuse it.

A free address such as gmail.com cannot be verified for sending, so Brevo shows an address of its own as the
sender. Replies still reach the business. With an own domain, verify it in Brevo and change `EMAIL_FROM`.

### WhatsApp (Meta Cloud API)

1. On Meta for Developers, make an app for WhatsApp and add the number that will send. It must not be in use
   in the WhatsApp app.
2. Set `WHATSAPP_TOKEN` (a system user's token without an expiry date), `WHATSAPP_PHONE_NUMBER_ID` and
   `WHATSAPP_ACCOUNT_ID` ("Messaging account ID" on Meta's newer screens). Both IDs must come from the account
   with the real number, not from Meta's test account.
3. In Admin → Settings → Email and WhatsApp: connect the number with a PIN, send the messages for approval,
   and send a test.
4. Optional, for delivery ticks and customers' replies: publish the Meta app, set `WHATSAPP_APP_SECRET`, then
   paste the address and token shown there into Meta's webhook settings and subscribe to `messages`.

The texts are templates in `src/shared/lib/messages.ts`. Changed wording needs a new template name (raise the
number at the end) and a new approval.

### Photos (Cloudinary)

With the Cloudinary keys set, photos picked in the admin panel go straight from the browser to
Cloudinary (the server only signs the upload), and customers' photos on service requests are
checked and stored by the server. Without them, an admin photo upload shows "Photo uploads are not
set up yet", and customer photos are kept in the database (up to about 2 MB each).

## Put it online

1. **Database**: a Neon database. The pooled address goes in `DATABASE_URL`, the direct one in `DIRECT_URL`.
2. **API**: `ss-backend` as a Railway service with the settings above. Railway runs `npm run build` and
   `npm start`, which applies the migrations and then starts the server. Set the health check to `/api/health`.
   On Railway, changed variables only count after **Deploy**.
3. **Website**: `ss-frontend` on Vercel, with `VITE_API_URL` set to the API's address.
4. Put the website's address in `CORS_ORIGINS` and `SITE_URL` on the API.
5. Open `/admin` on the website, sign in and press **Set up the website**.

Railway's small plans block SMTP, so email goes through Brevo's web API.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Runs the API and restarts it when a file changes |
| `npm run build` | Compiles to `dist/` |
| `npm start` | Applies the migrations and runs the compiled server |
| `npm run typecheck` | Checks the types |
| `npm test` | Checks that need no database: input checks, sign-in, messages and fallbacks |
| `npm run sync-shared` | Copies the shared code from `ss-frontend` |
| `npm run db:up` / `db:down` | Starts or stops the local Postgres in Docker |
| `npm run db:migrate` | Makes a new migration after changing `prisma/schema.prisma` |
| `npm run db:deploy` | Applies the migrations |
| `npm run db:studio` | Opens a browser view of the tables |

## Where things are

```
prisma/               the tables and their migrations
src/server.ts         starts the server and the morning timer
src/app.ts            the Express app: security headers, CORS, routes, errors
src/config/env.ts     the settings, checked when the server starts
src/routes/           public.ts (website), admin.ts (sign-in, admin), whatsapp.ts (Meta's reports)
src/services/         site.ts (what visitors and customers do), admin.ts (sync, set-up),
                      alerts.ts (messages, morning plan), connections.ts (the set-up screen)
src/lib/              database access, sign-in, WhatsApp, email, uploads
src/shared/           copied from the frontend: do not edit here
```

### How the data is stored

Records are stored the way the frontend uses them, as JSON in one `Item` table (collection + id),
with indexed columns for the lookups the website needs: the customer's link, their phone number,
and referral codes. Settings, prices, service areas and website content are documents in the
`Doc` table. Numbers for references (`SS-2027-0001`, quotations, invoices) come from the `Counter`
table, which only counts up, so two people can never get the same number.
