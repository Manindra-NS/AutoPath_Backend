# Google Sign-In & OAuth 2.0 Setup Guide (Backend)

AutoPath includes a backend-only Google authentication foundation powered by:
- **OAuth 2.0 Authorization Code flow with PKCE (`S256`) and signed CSRF `state`** (`GET /api/auth/google` → `GET /api/auth/google/callback`)
- **Google Identity Services ID token verification** (`POST /api/auth/google/verify`, alias `POST /api/auth/google/callback`)

By default, anonymous contributions remain enabled (`REQUIRE_AUTH_FOR_CONTRIBUTIONS=false`).

---

## 1. Values to Create in Google Cloud Console

1. Open [Google Cloud Console](https://console.cloud.google.com/) and select or create a project.
2. Go to **APIs & Services → OAuth consent screen**:
   - Choose **External** (or Internal for Workspace-only).
   - Fill in app name (**AutoPath**), user support email, and developer contact email.
   - Add scopes: `openid`, `email`, `profile`.
   - In testing mode, add test Gmail accounts (publish to production when ready).
3. Go to **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Application type: **Web application**
   - Name: `AutoPath Web Backend`
4. Copy the generated credentials into `AutoPath_Backend/.env` (**never** put the Client Secret in frontend code or git):
   - **Client ID** → `GOOGLE_CLIENT_ID`
   - **Client Secret** → `GOOGLE_CLIENT_SECRET`

### Authorized JavaScript Origins
Add the exact frontend origins that will initiate sign-in or render Google Identity buttons:
- Local development:
  - `http://localhost:5173`
  - `http://127.0.0.1:5173`
  - *(add your admin/secondary local port if needed)*
- Production:
  - `https://your-production-frontend-domain.com`

### Authorized Redirect URIs (Callback URLs)
Add the exact backend callback endpoint(s):
- Local development:
  - `http://localhost:5000/api/auth/google/callback`
- Production:
  - `https://your-production-api-domain.com/api/auth/google/callback`

---

## 2. Backend Environment Variables (`.env`)

See `.env.example` for safe placeholder values:

| Variable | Purpose |
| --- | --- |
| `REQUIRE_AUTH_FOR_CONTRIBUTIONS` | Feature flag. `false` (default) allows anonymous & signed-in contributions. `true` rejects anonymous `POST`/`PUT /api/contributions` with HTTP `401`. |
| `USER_JWT_SECRET` | Secret for signing user session JWTs (`tokenType: 'user'`). Keep separate from admin `JWT_SECRET` in production. |
| `USER_JWT_EXPIRES_IN` | Session lifetime (default `7d`). |
| `AUTH_COOKIE_SAME_SITE` | Cookie `SameSite` policy (`lax` for local/same-site; `none` with `AUTH_COOKIE_SECURE=true` for cross-origin HTTPS). |
| `AUTH_COOKIE_SECURE` | `true` in HTTPS production, `false` for local HTTP development. |
| `AUTH_RATE_LIMIT_WINDOW_MS` | Auth rate limit window in ms (default `900000` / 15 min). |
| `AUTH_RATE_LIMIT_MAX` | Max auth requests per IP per window (default `20`). |
| `GOOGLE_CLIENT_ID` | OAuth 2.0 Web Client ID from Google Cloud Console. |
| `GOOGLE_CLIENT_SECRET` | OAuth 2.0 Client Secret (backend only; required for redirect code flow). |
| `GOOGLE_CALLBACK_URL` | Must match an Authorized Redirect URI in Google Cloud Console. |
| `GOOGLE_OAUTH_STATE_SECRET` | Secret for signing OAuth CSRF `state` tokens. |
| `GOOGLE_ALLOWED_ORIGINS` | Comma-separated frontend origins allowed by CORS and redirects. |
| `GOOGLE_ALLOWED_REDIRECT_URLS` | Comma-separated allowlist for post-login redirect targets. |
| `GOOGLE_AUTH_SUCCESS_REDIRECT` | Default frontend URL redirected to after `GET /api/auth/google/callback` succeeds. |
| `GOOGLE_AUTH_FAILURE_REDIRECT` | Default frontend URL redirected to if Google sign-in fails or is cancelled. |

---

## 3. How to Enable Mandatory Login Later

No code rewrite is required:

1. Run database migrations (if not already applied):
   ```bash
   npm run migrate
   ```
2. Configure the Google OAuth variables above in production/backend `.env`.
3. Change one flag in `.env`:
   ```env
   REQUIRE_AUTH_FOR_CONTRIBUTIONS=true
   ```
4. Restart the backend server.

Behavior automatically switches:
- `GET /auth/config` and `GET /api/auth/config` return `{ "googleAuthEnabled": true, "requireAuthForContributions": true }`.
- `GET /api/auth/status` continues to return HTTP `200` (with `authenticated: false` when signed out).
- `POST /api/contributions`, `PUT /api/contributions/:id`, and `PATCH /api/contributions/:id` return **HTTP 401** with `{ "success": false, "code": "AUTH_REQUIRED_FOR_CONTRIBUTIONS", "message": "Please sign in with Google before contributing." }` for anonymous requests.
- Signed-in users (`autopath_user_token` HttpOnly cookie or `Authorization: Bearer <user_jwt>`) continue to succeed and have their internal user ID recorded in `contributed_by_user_id`.
- Existing anonymous records remain valid (`contributed_by_user_id = NULL`).
- Google user session tokens are strictly scoped (`tokenType: 'user'`) and cannot access `/api/admin/*` endpoints.
