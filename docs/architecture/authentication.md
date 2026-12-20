# Authentication and OAuth login

The server owns every authentication decision. A browser, desktop shell, device UI or WebSocket client only carries credentials; none of them can mint a session.

## Identity model

An account is an `AuthToken` record in `auth.json`, created by an administrator or by an enabled OAuth auto-registration rule. Every account always has a random access token; a username/password credential and OAuth identities are additional ways to sign in to that same account.

- `role` (`viewer`, `operator`, `admin`) and `operatorIds` live on the account, not on the login method. `authPlugin` resolves the JWT to the token id and reloads the current role, operator ids and permission grants on every request.
- HTTP requests authenticate with `Authorization: Bearer <jwt>`. WebSocket clients pass the same JWT as a query parameter.
- Token login (`POST /api/auth/login`), password login (`POST /api/auth/login-password`) and OAuth login all end by signing the same JWT payload shape and returning the same `LoginResponse` fields.

## OAuth providers

`auth.json` persists `oauth.providers`. Each provider has an id (`[a-z0-9-]`), type (`oidc` or `qq`), display name, client id/secret, allowed callback origins, enabled flag and `autoRegister` flag. OIDC providers also store `issuer` and optional `scopes`; the default scope set is `openid profile email`.

- Secrets never leave the server: `GET /api/auth/oauth/config` omits `clientSecret` and reports `hasClientSecret`. Saving a provider without a secret keeps the stored one; a new provider without a secret is rejected.
- The callback path is fixed to `/api/auth/oauth/:provider/callback`; each provider stores one or more allowed origins (scheme, host and optional port, no path). The login page and Account security pass the current `window.location.origin`; the server uses the matching configured origin or falls back to the first one, and records the full callback URL in authorization state. Origins not listed for the provider are ignored. The server never derives callback URLs from `Host` or forwarded headers, so proxy host rewrites cannot break token exchange.
- `OAuthManager` keeps two in-memory stores with TTL and capacity limits: authorization state (provider, mode, redirect URI, PKCE verifier, nonce, optional binding token id) and pending-link tickets for unlinked identities. Both are single-use.
- OIDC uses `openid-client` discovery, authorization code + PKCE (`S256`), `state`, `nonce` and ID token validation. The ID token subject is the account link key; display name and email are optional profile claims.
- QQ uses QQ Connect OAuth2 (`graph.qq.com`): authorization code, token exchange, `me` for the openid, then `get_user_info` for an optional nickname. The openid is the link key. QQ does not support PKCE or OIDC ID tokens.

## Login and binding behavior

- `GET /api/auth/oauth/providers` lists enabled providers for the login page. `GET /api/auth/oauth/:provider/start?origin=...` and the callback are public; `POST /api/auth/oauth/exchange` is public and single-use. `POST /api/auth/oauth/:provider/bind` accepts an optional `{ origin }` body for signed-in binding.
- By default an OAuth identity signs in only if it is already linked to an account. An unlinked identity does not create an account: the callback redirects to the login page with a one-time pending-link ticket, and the user links it by entering an existing access token or username/password. `POST /api/auth/oauth/pending/:ticket/bind-login` verifies those credentials with the same checks and limiter as password/token login, binds the identity, and returns a normal login response.
- With `autoRegister: true`, an unlinked identity creates a new `viewer` account with no operator access and no password; administrators raise its role or grant operators manually. An identity bound to a revoked or expired account stays disabled instead of registering a fresh account.
- Signed-in users manage links from Account security: `POST /api/auth/oauth/:provider/bind` returns a provider authorization URL, the callback records the link, and `DELETE /api/auth/oauth/links/:provider` removes it. An OAuth identity can belong to at most one account.
- Self-service linking is gated by the per-account `allowSelfOAuthBinding` flag (default off, toggled by administrators in token management). Starting a bind, unlinking and the pending-link `bind-login` request all require the flag; `GET /api/auth/me` reports it so Account security can disable the controls. `allowSelfLoginCredential` stays specific to username/password self-service.
- Login, bind and pending-link callbacks deliver a one-time login code in the URL fragment (`#oauth_login_code=...`), mirroring the existing browser login code flow. The frontend exchanges it for a JWT, stores it like other sessions, and strips the fragment. State, pending tickets, error codes and bind results are also stripped from the URL.
- OAuth UI is limited to browser sign-in. Desktop shells authenticate locally with the admin token and a one-time browser login code; they do not render OAuth provider buttons.

## Public route boundary

`authPlugin` skips JWT verification only for `GET /api/auth/oauth/providers`, `GET /api/auth/oauth/:provider/start`, `GET /api/auth/oauth/:provider/callback`, `POST /api/auth/oauth/exchange` and `POST /api/auth/oauth/pending/:ticket/bind-login`. Provider configuration, start-bind and unlink routes require an authenticated account, and configuration requires `admin`.
