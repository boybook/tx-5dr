# Open Host issues from the plugin review

Both behaviors predate the activity CQ and decode presentation changes. The relevant
paths were present in `e610b6e` and `734553d8`. Track fixes separately from the
new activity controller checks and setup hint filtering.

## P1 — Ordinary automatic calls can outlive their controller

In `packages/server/src/plugin/DecisionOrchestrator.ts`, `runAutoCall` checks
operator intent and source frames across asynchronous execution planning.
The new controller revalidation covers utilities declaring activity CQ tokens,
including their plain CQ proposals. Other controllers still rely on the older
checks. A candidate may survive disabling, pausing or replacing its source.

Use the production plugin manager harness with a non-activity controller.
Hold the execution plan, change controller eligibility, then release the plan.
Repeat at the audio offset boundary. Observe the Host call request without RF.
The race was reproduced with the activity controller before its fix. The legacy
case is inferred from the shared code and needs its own regression.

Acceptance requires that a stale controller cannot initiate a call, including
after reload under the same name. Preserve ordinary valid proposals, arbitration
and the behavior of already committed transmissions.

## P1 — Revocation during a WebSocket session

Review `WSConnection.hasOperatorAccess` in `packages/server/src/websocket/WSServer.ts`
and `AuthManager.getTokenCurrentPermissions` in `packages/server/src/auth/AuthManager.ts`.
Cached administrator roles can bypass a fresh lookup. If current permissions are
missing, the session can fall back to its initial operator list. An existing
socket could retain access after token revocation, expiry or role downgrade.
This is a code review finding. No live credentials were tested.

Use isolated test tokens and two operators. Revoke, expire or downgrade a token
during live delivery and history restoration. Exercise list, incremental and
in-flight sends. Require that protected data stops reaching the affected client
and another authorized client continues receiving updates. Preserve intentional
authentication-disabled local access and public redaction.
