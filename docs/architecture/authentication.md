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
- The server matches the request host and port against the allowed OAuth origins and takes the scheme from the matching entry. The bundled nginx and desktop gateway report their own HTTP hop when TLS ends at an outer proxy, so the reported scheme only decides between two entries with the same host. Only a loopback peer can supply the external host via `X-Forwarded-Host`. A proxy must keep the browser's host, including any non-default port. The callback, pending requests and exchange must use the same external origin as the start request.
- The server redacts OAuth parameters in request logs. Proxies log independently. The Vite proxy forwards the browser host and scheme without logging request URLs. The Docker nginx `$request` format can record callback query strings containing `code` and `state`. Keep query strings out of access and debug logs for OAuth routes.

## Browser transactions

`openid-client` handles discovery, authorization code exchange, PKCE (`S256`), `state`, `nonce` and ID token validation. The browser carries purpose-specific AES-256-GCM cookies under `/api/auth/oauth`. Cookies use `HttpOnly`, `SameSite=Lax` and, on HTTPS, `Secure`. The server checks the origin and provider configuration revision on each transaction. Saving provider settings or restarting the server invalidates outstanding transactions.

Authorization state and pending links expire after ten minutes. Neither allocates a per-request entry on the server. The provider enforces single use of authorization codes. The browser removes OAuth fragments from the address bar before making requests.

- **Linked identity.** The callback returns `#oauth_login_code=...` and a matching cookie. The browser exchanges both at `POST /api/auth/oauth/exchange` for a JWT. The server checks the provider, current binding and account validity again. These single-use codes expire after two minutes and have a separate store from desktop browser login codes.
- **Unlinked identity.** The callback returns `#oauth_pending=1` and an encrypted pending cookie. No account is created. The tab fetches the provider, account name and a random `pendingId` from `GET /api/auth/oauth/pending`. It submits that identifier in the body of `POST /api/auth/oauth/pending/bind-login` with existing credentials or `DELETE /api/auth/oauth/pending` to cancel. The identifier must match the current cookie so a stale tab cannot submit or cancel a different account. Cancellation clears the browser cookie. The server rejects an identity already linked at bind time. A successful bind returns a normal login response.
- **Signed-in binding.** `POST /api/auth/oauth/:provider/bind` returns the authorization URL. The callback records the link and returns a status fragment. `DELETE /api/auth/oauth/links/:provider` removes the account's links to the provider.

Administrators manage providers and individual bindings on the Users & tokens page. `GET /api/auth/tokens` lists identities. `DELETE /api/auth/tokens/:id/oauth-links/:provider` removes the exact issuer and subject supplied in the request body. Both routes require administrator privileges. Removing a provider leaves its bindings available for review and removal. Startup validates the stored configuration without importing old OAuth callback settings into the remote access allowlist.

The per-account `allowSelfLoginCredential` flag controls both self-service password changes and OAuth linking and unlinking. It defaults to off. Administrators upgrading an existing deployment should review accounts where this flag is already enabled. The legacy `allowSelfOAuthBinding` field is ignored. Provider and link updates are serialized and published in memory only after persistence succeeds.

Desktop shells use local authentication and the desktop browser login code flow. OAuth provider buttons appear only in the browser.

## Public route boundary

Under `/api/auth/oauth`, the public operations are `GET /providers`, `GET /:provider/start`, `GET /:provider/callback`, `GET /pending`, `DELETE /pending`, `POST /pending/bind-login` and `POST /exchange`. Pending credential verification shares the login limiter. Starts have their own limiter, because they wait for the provider and must not block token or password login while it is down. Signed-in binding and unlinking require an authenticated account. Reading and updating provider settings require the admin role.
