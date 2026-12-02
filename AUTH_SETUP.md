# UDOKS secure authentication and dashboard setup

This branch builds on the Supabase email/password authentication foundation and connects the private studio routes to authenticated sessions and per-user project persistence.

## What is implemented

- Supabase Auth registration, sign-in, email verification, password recovery, persistent sessions, and sign-out.
- A shared verified-session guard on `platform/index.html`, `platform/editor.html`, and `platform/udok.html`.
- Private routes redirect to `platform/auth.html` when a session is missing or invalid. The original route is retained as a same-origin redirect target after sign-in.
- Session refresh is handled by the Supabase client. A failed/expired session is cleared locally and returns to the public auth page. If global sign-out cannot reach Supabase, the guard falls back to clearing this device's session and reports that other sessions may remain active.
- Dashboard projects load from `GET /api/projects`; creating an animation brief saves a private project through `POST /api/projects`.
- The dashboard lists the signed-in user's generation requests from `GET /api/jobs`. Text-to-video briefs can be recorded through `POST /api/jobs`; this creates a private queue record only and does not start rendering until a provider worker is connected.
- Cut Studio can load a saved project and save its edit-plan metadata through the authenticated project API.
- The Udok companion request includes the Supabase access token and the companion server verifies it with Supabase Auth.
- User project/profile/job API operations use the caller's access token and public anon key so Supabase RLS is applied. Server-side ownership filters provide an additional authorization boundary. The schema revokes inherited anon/PUBLIC table and schema grants before granting the minimum authenticated privileges.
- The database checks that a generation job cannot reference a project owned by a different user.
- The service-role key and AI provider keys remain server-side only.

**Media boundary:** the Cut Studio stores project settings and clip/audio metadata only. Imported video and audio files stay on the creator's device; this change does not upload source media or provide cloud rendering.

## 1. Configure Supabase

1. Create a Supabase project.
2. In **Authentication → Providers**, enable Email.
3. Set the Site URL to the deployed frontend origin.
4. Add these redirect URLs to **Authentication → URL Configuration → Redirect URLs**:
   - `https://YOUR-FRONTEND-HOST/platform/auth.html`
   - `https://YOUR-FRONTEND-HOST/platform/auth.html?flow=recovery`
5. Choose whether email confirmation is required.
6. Run `server/supabase-schema.sql` in the Supabase SQL Editor. This creates profiles, projects, generation jobs, RLS policies, and the job/project ownership trigger. Do not disable RLS.

The browser config uses only the Supabase project URL and public anon/publishable key. Those values are not substitutes for RLS.

## 2. Configure the frontend

Edit `platform/udoks-config.js` with these public values:

- `supabaseUrl`: Supabase project URL.
- `supabaseAnonKey`: Supabase anon/publishable key.
- `dataApiUrl`: public origin of the UDOKS data API.
- `companionApiUrl`: public origin of the Udok companion API.

Example shape is in `platform/udoks-config.example.js`. Do not put the Supabase service-role key, Anthropic key, Runway key, or any other provider secret in either browser file.

## 3. Configure the UDOKS data API

Deploy `server/udok-data-api.mjs` as a Node 18+ Render Web Service:

- Build command: `echo "No build required"`
- Start command: `node server/udok-data-api.mjs`
- Health check: `/api/health`

Set these Render environment variables:

- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY` — optional private server secret; required only if you enable the admin overview. It is used only after the caller is authenticated and confirmed as an admin.
- `FRONTEND_ORIGIN` — exact frontend origin, for example `https://YOUR-FRONTEND-HOST`.

Normal profile, project, and job reads/writes use the user's bearer token plus the anon key, so Supabase RLS policies apply. The API also filters records by the authenticated user ID. The service-role key bypasses RLS by design and must never be used for ordinary user operations or exposed to the browser. The schema grants it read access to these application tables for the optional admin overview; ordinary creator reads and writes continue to use the caller's token.

## 4. Configure the Udok companion API

Deploy `server/udok-api.mjs` as a separate Node 18+ Render Web Service:

- Build command: `echo "No build required"`
- Start command: `node server/udok-api.mjs`
- Health check: `/api/health`

Set these Render environment variables:

- `ANTHROPIC_API_KEY` — private server secret.
- `ANTHROPIC_MODEL` — optional model override.
- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `FRONTEND_ORIGIN` — exact frontend origin. Multiple origins may be comma-separated.

The companion server rejects chat requests without a valid Supabase access token. CORS is not treated as authentication.

## 5. Optional admin setup

Register the trusted owner account first. Then obtain its Auth user UUID from Supabase Authentication → Users and run this SQL manually:

```sql
update public.profiles
set is_admin = true
where id = 'YOUR_AUTH_USER_UUID';
```

Never expose a browser action that lets a user set their own `is_admin` value.

## 6. Verification checklist

1. With no session, open each private route directly:
   - `/platform/index.html`
   - `/platform/editor.html`
   - `/platform/udok.html`
   Each must redirect to `/platform/auth.html`.
2. Sign in, confirm the requested route opens, then refresh it.
3. Sign out from each private page and confirm the public auth page opens.
4. Revoke a session or let it expire; confirm the next protected request returns to auth.
5. Create a project brief on the dashboard; confirm it appears in My Projects after refresh.
6. Open the project in Cut Studio, save the plan, refresh, and load it again. Reimport local media because source files are not uploaded.
7. Create two test accounts. Confirm each sees only its own projects and jobs.
8. Attempt to attach a job to a project belonging to the other test account; the API and database trigger must reject it.
9. Confirm unauthenticated calls to `/api/projects`, `/api/jobs`, and `/api/udok/chat` return 401.
10. Confirm admin overview returns 403 for a non-admin account.

## Automated API regression tests

Run the credential-free data API tests with Node.js 18 or later:

```sh
node --test server/tests/*.test.mjs
```

The tests start a local mock Supabase service and the UDOKS data API, verify missing/invalid bearer rejection, JSON-object validation, server-enforced project ownership, per-account project/job isolation, and rejection of cross-account project links. They also verify that all private studio pages load the shared guard before their inline scripts and that the inline scripts parse. A mocked-browser guard suite exercises missing sessions, expired/invalid sessions, missing public configuration, bearer-token API requests, blocked API origins, API 401 expiry, and explicit sign-out redirects. Static SQL assertions confirm RLS on profiles, projects, and generation jobs, owner-scoped policies, and the same-owner job/project trigger. These credential-free tests do not replace a live two-account test against the configured Supabase project.

## Owner actions still required

- Supply the real Supabase URL and public anon key in `platform/udoks-config.js`.
- Run the SQL schema in the intended Supabase project.
- Set the private Render environment variables for both services. The data API's service-role key is only needed if the admin overview is enabled.
- Set `FRONTEND_ORIGIN` to the actual deployed frontend origin and set the two public API URLs in the browser config.
- Configure Supabase email delivery and redirect allow-list.
- Register the owner account and grant admin access with the SQL above if the admin dashboard is required.
- Deploy the updated frontend and both backend services. No live deployment is claimed by this code change.
