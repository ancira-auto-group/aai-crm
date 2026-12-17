# AAI for CRM server

Next.js app that provides:

- **Accounts**: email/password sign-in for the extension (bearer tokens) and the admin page (httpOnly cookie)
- **OpenAI relay**: `POST /api/generate` streams results using the one server-side OpenAI key, with each user's assigned model; `POST /api/features` picks a vehicle's key features for HomeNet IOL
- **Usage tracking**: one `usage_events` row per request, tagged with the user and counted toward one rooftop (`usage_event_rooftops`): the store a multi-store user picked, otherwise their first active rooftop alphabetically
- **Admin page** at `/admin`: usage reports, users, rooftops, prompts

Data lives in Neon Postgres (`db/schema.sql`).

## Environment variables

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | Yes | Neon Postgres connection string (pooled) |
| `OPENAI_API_KEY` | Yes | The organization's OpenAI key. Only the server ever sees it. Use a project key with a monthly budget. |
| `DEFAULT_MODEL` | No | Model for users without one assigned: `gpt-6-luna` (default), `gpt-6.1-terra` or `gpt-6.1-sol` |
| `REPORT_TIMEZONE` | No | Time zone for report dates and "this month" (default `America/Chicago`) |
| `MIN_EXTENSION_VERSION` | No | Reject requests from older extension versions, e.g. `3.0.0` |
| `ALLOWED_EXTENSION_IDS` | No | Comma-separated Chrome extension IDs allowed to call the API. If unset, any extension may call it (it still needs a valid sign-in). |
| `OPENAI_BASE_URL` | No | Override the OpenAI API base URL (for testing against a mock) |
| `DATABASE_DRIVER` | No | Set to `pg` to use a regular local Postgres instead of Neon's HTTP driver (local development only) |
| `SSO_HUB_URL` | No | `https://auth.ancira.app`. With `SSO_APP_KEY`, turns on Ancira Auth sign-in (below). |
| `SSO_APP_KEY` | No | This app's key from Ancira Auth (Apps → AAI CRM → Create app key). Secret. |
| `DWIGHT_API_URL`, `DWIGHT_API_KEY`, `DWIGHT_FEEDBACK_DEALERS` | No | All three turn on rating Dwight's messages in VinSolutions, e.g. `DWIGHT_FEEDBACK_DEALERS=12345=NIS` (VinSolutions dealer id = rooftop name). `DWIGHT_API_KEY` is secret. See [docs/dwight-feedback.md](../docs/dwight-feedback.md). |

## Ancira Auth sign-in

With `SSO_HUB_URL` and `SSO_APP_KEY` set, people use their one Ancira password (auth.ancira.app) here too:

- The extension's and admin page's sign-in form is unchanged; the server checks the email and password with
  Ancira Auth and creates or updates the local user from it (name, role, rooftops). Ancira Admins and Super
  Admins are `admin` here; Users and Managers are `user`. Rooftop ids are the location codes in Ancira Auth.
- Sessions are re-checked with Ancira Auth every 5 minutes, so removing someone there signs them out here.
  Extension sessions from before the switch are linked by user id, so nobody has to sign in again.
  If Ancira Auth can't be reached, signed-in people keep working and new sign-ins are asked to retry.
- People, roles, rooftop assignments and passwords are managed in Ancira Auth; the admin page links there.
  Only each person's AI model is still set here. The extension's "change password" points to Ancira Auth.
- A new rooftop added here must also be added to AAI CRM's locations in Ancira Auth (`<id> <name>`)
  before people can be assigned to it.

Unset either variable to go back to this app's own passwords.

## First-time setup

1. **Database**: create the schema (safe to re-run after schema changes):
   ```bash
   DATABASE_URL='postgresql://…' npm run migrate
   ```
2. **First admin**: prints a temporary password, which you change on first sign-in:
   ```bash
   DATABASE_URL='postgresql://…' npm run create-admin -- you@ancira.com "Your Name"
   ```
3. **Deploy to Vercel**: import the repository with **Root Directory** `server`, and set the environment variables above for Production.
4. Add the custom domain (production: `aai-crm.ancira.app`, managed in the Vercel team's DNS), then open `https://aai-crm.ancira.app/admin`, sign in, add rooftops, then add users.
5. Put the deployment's URL in `extension/config.js` (`AAI_DEFAULT_SERVER_URL`) and release the extension.

On first use, the Enhance and Reply prompts are imported from the GitHub Gists the 2.x extension used. If that import fails, built-in defaults are used. Either way, they can be edited or re-imported on the **Prompts** tab.

## Local development

You need Node 20 or later and a Postgres database: a Neon branch, or any local Postgres with `DATABASE_DRIVER=pg`.

```bash
cd server
npm install
export DATABASE_URL='postgresql://…' OPENAI_API_KEY='sk-…'
npm run migrate
npm run create-admin -- you@example.com
npm run dev
```

Then point a development copy of the extension at `http://localhost:3000` (extension settings → **Advanced** → **Server URL**).

## Tests

`test/api.test.mjs` runs the API end to end against a built server, a throwaway Postgres database and a mock OpenAI (`test/mock-openai.mjs`). CI runs it on every pull request (the `api-tests` job). To run it locally:

```bash
export DATABASE_URL='postgresql://…/aai_test' DATABASE_DRIVER=pg OPENAI_API_KEY=sk-test \
  OPENAI_BASE_URL=http://127.0.0.1:4010/v1 MIN_EXTENSION_VERSION=3.0.0 \
  DWIGHT_API_URL=http://127.0.0.1:4011 DWIGHT_API_KEY=test-dwight-key DWIGHT_FEEDBACK_DEALERS=1001=NIS
npm run build && npm run migrate
node test/mock-openai.mjs & node test/mock-dwight.mjs & npx next start -p 3000 &
TEST_DATABASE=1 npm test
```

The tests empty every table first, so they refuse to run without `TEST_DATABASE=1`. Never point them at production.

## API

All responses are JSON unless noted. Errors look like `{ "error": "message", "code": "optional_code" }`.

| Endpoint | Who | Description |
|---|---|---|
| `POST /api/auth/login` | anyone | `{ email, password, client: 'extension' \| 'web' }` → `{ token, user }` (extension) or a session cookie (web) |
| `POST /api/auth/logout` | signed in | Ends the current session |
| `POST /api/auth/password` | signed in | `{ currentPassword, newPassword }`; signs out other sessions |
| `GET /api/me` | signed in | User (with `rooftops`), model, and this month's usage |
| `POST /api/generate` | signed in | `{ mode: 'enhance' \| 'response', text, additionalContext?, rooftopId?, variant?, conversation? }` (`conversation`: recent texts `[{ from: 'customer' \| 'dealership', name?, time?, text }]`, oldest first) → server-sent events: `delta`, `done` or `error` |
| `POST /api/features` | signed in | `{ vehicle: { year, make, model, trim? }, installedOptions?, edmundsUrl, edmundsText, rooftopId?, cacheOnly? }` → `{ trim, trimSource: 'selection' \| 'unknown', features: [...], installed: [...], note, requestId, cached }`. `installedOptions` are the options and packages checked in HomeNet on a new vehicle (up to 60); what they provide counts too, and `installed` names the features that come from them. Answers are remembered in `feature_cache` with no time limit (purge with `DELETE FROM feature_cache`); with `cacheOnly` (no `edmundsText`) only a remembered answer is returned, else `{ miss: true }`. Legacy raw selection and HomeNet page text are ignored. Key features of a HomeNet IOL vehicle, picked with the `features` prompt from the Edmunds trims page the extension read. Counted as a request (mode `features`) |
| `POST /api/dwight/lookup` | signed in, at the dealer's store | `{ dealerId, customerId, items: [{ channel: 'sms' \| 'email', messageId }] }` (ids as digit strings, up to 50) → `{ matches: [{ channel, messageId, responseRef, feedback }] }`: which are Dwight's verified sends, with this person's vote. Off unless the `DWIGHT_*` settings are set |
| `POST /api/dwight/feedback` | signed in, at the dealer's store | `{ responseRef, dealerId, customerId, channel, messageId, vote: 'up' \| 'down', correctedText? }` → `{ feedback: { vote, correctedText, updatedAt } }` |
| `GET /api/admin/usage?from&to` | admin | Totals plus breakdowns by rooftop, user and day |
| `GET, POST /api/admin/users` | admin | List, or create `{ email, name, role, rooftopIds, model }` (returns a temporary password) |
| `PATCH /api/admin/users/:id` | admin | `{ name, role, rooftopIds, model, active, unlock }`; leaving out `rooftopIds` keeps the current rooftops |
| `POST /api/admin/users/:id/reset-password` | admin | New temporary password; signs the user out everywhere |
| `GET, POST /api/admin/rooftops` | admin | List, or create `{ name }` |
| `PATCH /api/admin/rooftops/:id` | admin | `{ name, active }` |
| `GET, PUT /api/admin/prompts` | admin | Read, or update `{ mode, content }` / `{ mode, importUrl }` |

Error codes the extension acts on: `signed_out` and `disabled` (the extension forgets its session), `password_change_required`, and `update_required` (HTTP 426).

## Security notes

- Passwords are hashed with scrypt. Five failed sign-ins lock an account for 15 minutes; admins can unlock it sooner.
- Session tokens are random 256-bit values; only their SHA-256 hash is stored. Extension sessions last 60 days, admin page sessions 1 day. Disabling a user or resetting their password ends all of their sessions.
- The admin page uses a `SameSite=Strict`, httpOnly cookie, and every write requires a JSON body.
- Phone numbers, emails and SSNs are redacted in the browser before text is sent. The server logs token counts, not message text.
