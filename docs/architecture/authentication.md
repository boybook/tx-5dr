# Authentication and OAuth login

The server owns every authentication decision. A browser, desktop shell, device UI or WebSocket client only carries credentials; none of them can mint a session.

## Identity model

An account is an `AuthToken` record in `auth.json`, created by an administrator. Every account always has a random access token; a username/password credential and OAuth identities are additional ways to sign in to that same account.

- `role` (`viewer`, `operator`, `admin`) and `operatorIds` live on the account, not on the login method. `authPlugin` resolves the JWT to the token id and reloads the current role, operator ids and permission grants on every request.
- HTTP requests authenticate with `Authorization: Bearer <jwt>`. WebSocket clients pass the same JWT as a query parameter.
- Token login (`POST /api/auth/login`), password login (`POST /api/auth/login-password`) and OAuth login all end by signing the same JWT payload shape and returning the same `LoginResponse` fields.

## OAuth providers

`auth.json` persists `oauth.providers`. Each provider has an id (`[a-z0-9-]`), type `oidc`, display name, client id/secret, enabled flag, issuer and optional scopes. The default scope set is `openid profile email`.

- Secrets never leave the server: `GET /api/auth/oauth/config` omits `clientSecret` and reports `hasClientSecret`. Saving a provider without a secret keeps the stored one; a new provider without a secret is rejected.
- The callback path is fixed to `/api/auth/oauth/:provider/callback`. Callback origins reuse `remoteAccess.allowedOrigins`, so an origin is configured once. The login page and Account security pass the current `window.location.origin`; the server rejects origins that are not in that list and requires the callback to return to the same origin.
- OAuth state and pending-link data are encrypted with AES-256-GCM in short-lived, HttpOnly, `SameSite=Lax` cookies derived from the server JWT secret. The callback consumes the browser cookie and clears it. The URL contains only a non-sensitive pending marker, so forwarding it to another browser cannot transfer the identity.
- OIDC uses `openid-client` discovery, authorization code + PKCE (`S256`), `state`, `nonce` and ID token validation. The ID token subject is the account link key; display name and email are optional profile claims.

## Login and binding behavior

- `GET /api/auth/oauth/providers` lists enabled providers for the login page. `GET /api/auth/oauth/:provider/start?origin=...`, the callback and `GET /api/auth/oauth/pending` are public; `/start` uses the shared per-IP login limiter, and `POST /api/auth/oauth/exchange` is public and single-use. `POST /api/auth/oauth/:provider/bind` accepts an optional `{ origin }` body for signed-in binding.
- By default an OAuth identity signs in only if it is already linked to an account. An unlinked identity does not create an account: the callback redirects to the login page with a non-sensitive pending marker. The browser reads the external account name from `GET /api/auth/oauth/pending` using its HttpOnly cookie, then submits an existing access token or username/password to `POST /api/auth/oauth/pending/bind-login`. The server reads the pending identity from the browser-bound cookie, verifies credentials with the same checks and limiter as password/token login, binds the identity, and returns a normal login response.
- Signed-in users manage links from Account security: `POST /api/auth/oauth/:provider/bind` returns a provider authorization URL, the callback records the link, and `DELETE /api/auth/oauth/links/:provider` removes it. An OAuth identity can belong to at most one account.
- Self-service credential changes and OAuth linking use the same per-account `allowSelfLoginCredential` flag, which is off by default and toggled by administrators in token management. Starting a bind, unlinking and pending-link `bind-login` all require the flag.
- OAuth identities are keyed by `issuer + sub`. Changing an issuer leaves old identities associated with the previous issuer and requires them to be bound again.
- Login, bind and pending-link callbacks deliver a one-time login code in the URL fragment (`#oauth_login_code=...`), mirroring the existing browser login code flow. The frontend exchanges it for a JWT, stores it like other sessions, and strips the fragment. State, pending markers, error codes and bind results are also stripped from the URL.
- OAuth UI is limited to browser sign-in. Desktop shells authenticate locally with the admin token and a one-time browser login code; they do not render OAuth provider buttons.

## Public route boundary

`authPlugin` skips JWT verification only for `GET /api/auth/oauth/providers`, `GET /api/auth/oauth/pending`, `GET /api/auth/oauth/:provider/start`, `GET /api/auth/oauth/:provider/callback`, `POST /api/auth/oauth/exchange` and `POST /api/auth/oauth/pending/bind-login`. Provider configuration, start-bind and unlink routes require an authenticated account, and configuration requires `admin`.
