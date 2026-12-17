# UDOKS authentication setup

This branch adds the first browser account experience for UDOKS using Supabase Auth and the existing Node data API.

## Included

- Email/password registration with display-name metadata.
- Email/password sign-in.
- Email verification flow (controlled by Supabase Auth settings).
- Password-reset email and password update flow.
- Persistent Supabase browser session with automatic token refresh and PKCE.
- Sign-out.
- Optional profile lookup through the protected `GET /api/me` endpoint.
- Existing data API routes continue to validate the Supabase access token and scope project/job queries to the authenticated user.

## 1. Configure Supabase

1. Create a Supabase project.
2. In **Authentication → Providers**, enable Email.
3. Set the Site URL to the deployed auth page origin.
4. Add the deployed auth page URL to **Authentication → URL Configuration → Redirect URLs**, including:
   - `https://YOUR-FRONTEND-HOST/platform/auth.html`
   - `https://YOUR-FRONTEND-HOST/platform/auth.html?flow=recovery`
5. Choose whether email confirmation is required. The UI supports both confirmation-required and immediate-session signup responses.
6. Open the Supabase SQL Editor and run `server/supabase-schema.sql`.

The SQL creates user profiles on signup and enables Row Level Security for profiles, projects, and generation jobs. Keep those policies enabled.

## 2. Configure the browser

Edit `platform/udoks-config.js` and set:

- `supabaseUrl`: Supabase project URL.
- `supabaseAnonKey`: Supabase publishable/anon key (safe to expose in a browser when RLS is correctly enabled).
- `dataApiUrl`: public base URL of the UDOKS data API, for example your Render service origin.

Only the public anon key belongs in this file. Never add the Supabase service-role key, Anthropic key, Runway key, or any other provider secret.

Open `/platform/auth.html` to register or sign in.

## 3. Configure the data API

Deploy `server/udok-data-api.mjs` as a separate Node 18+ Render Web Service:

- Build command: `echo "No build required"`
- Start command: `node server/udok-data-api.mjs`
- Health check: `/api/health`

Set these private Render environment variables:

- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY` (secret; server only)
- `FRONTEND_ORIGIN` (exact frontend origin)

The data API validates bearer tokens against Supabase Auth before serving user data. Project reads/updates/deletes are filtered by the authenticated user ID. Admin overview additionally checks the caller's `profiles.is_admin` flag.

To grant the trusted owner admin access, first register that account, then obtain its Auth user UUID from Supabase Authentication → Users and run this SQL manually:

```sql
update public.profiles
set is_admin = true
where id = 'YOUR_AUTH_USER_UUID';
```

Never make the browser able to set its own `is_admin` value.

## 4. Test checklist

- Register with a new email.
- If confirmation is enabled, open the email link and return to `/platform/auth.html`.
- Sign in and verify the account panel shows the signed-in email.
- Refresh the page and verify the session persists.
- Use Forgot password, open the email link, and set a new password.
- Sign out and verify the account panel closes.
- With the data API configured, verify `GET /api/me` works with the current session and returns 401 after sign-out.
- Create two accounts and verify each can only access its own projects/jobs.

## Important boundary

This is the authentication entry page and protected data API foundation. The existing static studio pages (`index.html`, `editor.html`, and `udok.html`) are not yet wrapped in a mandatory client-side route guard. Do not treat hiding a link as access control: keep private data behind the authenticated API/RLS boundary. The next integration step is to add a verified session guard to every private studio route and connect the workspace's project state to the authenticated project API.
