# Authentication and OAuth login

The server owns every authentication decision. A browser, desktop shell, device UI or WebSocket client can present credentials. Only the server can issue a session.

## Identity model

An administrator creates each account as an `AuthToken` in `auth.json`. Each account has a random access token. A username and password or linked OAuth identities offer additional ways to sign in to the same account.

- `authPlugin` resolves the JWT to a token id and reloads the account's current role, operator ids and permission grants on every request.
- HTTP requests authenticate with `Authorization: Bearer <jwt>`. WebSocket clients pass the same JWT as a query parameter.
- Token login (`POST /api/auth/login`), password login (`POST /api/auth/login-password`) and OAuth login all sign the same JWT payload shape and return the same `LoginResponse` fields.

## OAuth providers and origins

`auth.json` persists OIDC providers under `oauth.providers`. Each has an id, display name, client id and secret, enabled flag, issuer and optional scopes. The default scopes are `openid profile email`.

- The admin configuration API reports `hasClientSecret` and omits `clientSecret`. A blank secret retains the saved value only for the same provider id, type, issuer and client id. Changing the issuer or client id requires explicitly supplying a secret.
- The issuer must be the exact HTTPS issuer identifier, including any tenant path and trailing slash. Discovery document URLs are rejected. Both the discovery metadata issuer and the ID token's `iss` must match. Use a tenant-specific identifier for multi-tenant providers. Each unique pair of `iss` and `sub` can belong to one account. Changing the issuer requires a new binding.
- OAuth uses HTTPS origins in `remoteAccess.allowedOrigins` and also permits HTTP on `localhost`, `127.0.0.1` and `[::1]`. Other remote access features keep their existing origin rules. The browser supplies its origin at login or bind start. The request origin must match it. The callback path is fixed at `/api/auth/oauth/:provider/callback`.
- The server uses the connection scheme and Host header. Only a loopback peer can supply the external host and scheme via `X-Forwarded-Host` and `X-Forwarded-Proto`. A local proxy rewriting Host or terminating TLS must overwrite these headers with the original values, including any non-default port. The callback, pending requests and exchange must use the same external origin as the start request.
- The server redacts OAuth parameters in request logs. Proxies log independently. The Docker nginx `$request` format and the Vite proxy can record callback query strings containing `code` and `state`. Keep query strings out of access and debug logs for OAuth routes.

## Browser transactions

`openid-client` handles discovery, authorization code exchange, PKCE (`S256`), `state`, `nonce` and ID token validation. The browser carries purpose-specific AES-256-GCM cookies under `/api/auth/oauth`. Cookies use `HttpOnly`, `SameSite=Lax` and, on HTTPS, `Secure`. The server checks the origin and provider configuration revision on each transaction. Saving provider settings or restarting the server invalidates outstanding transactions.

Authorization states and pending links each have a ten-minute lifetime and a limit of 1,024 live identifiers per server process. Each state is consumed once. The browser removes OAuth fragments from the address bar before making requests.

- **Linked identity.** The callback returns `#oauth_login_code=...` and a matching cookie. The browser exchanges both at `POST /api/auth/oauth/exchange` for a JWT. The server checks the provider, current binding and account validity again. These single-use codes expire after two minutes and have a separate store from desktop browser login codes.
- **Unlinked identity.** The callback returns `#oauth_pending=...` and an encrypted pending cookie. No account is created. The tab reads the provider and account name from `GET /api/auth/oauth/pending?pendingId=...`. It submits the same `pendingId` and existing credentials to `POST /api/auth/oauth/pending/bind-login`, or cancels via `DELETE /api/auth/oauth/pending` with `pendingId` in the body. Each request must match the cookie. A stale tab cannot use or clear another tab's pending identity. Cancellation or a verified binding attempt consumes the pending link. A successful bind returns a normal login response.
- **Signed-in binding.** `POST /api/auth/oauth/:provider/bind` returns the authorization URL. The callback records the link and returns a status fragment. `DELETE /api/auth/oauth/links/:provider` removes the account's links to the provider.

The per-account `allowSelfLoginCredential` flag controls both self-service password changes and OAuth linking and unlinking. It defaults to off. Administrators upgrading an existing deployment should review accounts where this flag is already enabled. The legacy `allowSelfOAuthBinding` field is ignored. Provider and link updates are serialized and published in memory only after persistence succeeds.

Desktop shells use local authentication and the desktop browser login code flow. OAuth provider buttons appear only in the browser.

## Public route boundary

Under `/api/auth/oauth`, the public operations are `GET /providers`, `GET /:provider/start`, `GET /:provider/callback`, `GET /pending`, `DELETE /pending`, `POST /pending/bind-login` and `POST /exchange`. Start and pending credential verification share the login limiter. Signed-in binding and unlinking require an authenticated account. Reading and updating provider settings require the admin role.
