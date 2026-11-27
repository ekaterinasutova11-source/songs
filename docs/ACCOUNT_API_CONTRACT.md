# Account API (implementation contract, 27 October 2026)

All authentication responses use Cache-Control: no-store. Errors are JSON
`{error,code?}`; 429 includes integer Retry-After seconds and never logs out.
Unavailable providers return 503 `AUTH_PROVIDER_UNAVAILABLE`; no test codes
are returned to clients. New verified users are students with zero spaces.
Email and Yandex identities are not merged by matching email.

## Sessions

- GET `/auth/session`: `{authenticated,user,csrfToken,capabilities:{email,yandex},legacyAllowed}`.
  Anonymous: user/csrfToken null. User: `{id,email:null|string,nickname,role:'teacher'|'student'}`.
- POST `/auth/email/start` `{email,nickname?,client:'web'|'native'}` → `{challengeId,retryAfter:60}`.
- POST `/auth/email/verify` `{challengeId,code,client}` → authenticated session
  shape above, plus `sessionToken` only for native. Codes expire in 600 seconds,
  max 5 attempts; resend minimum 60 seconds, max 5/hour/address.
- Browser cookie `__Host-session`, Secure HttpOnly SameSite=Lax Path=/, no Domain.
  All cookie-authenticated POSTs require allowed Origin and X-CSRF-Token from
  session. Native uses `Authorization: Bearer <sessionToken>`, no cookie/CSRF.
- POST `/auth/logout` `{}` → `{ok:true}`; revokes current session immediately.
- GET `/auth/sessions` → `{sessions:[{id,client,created,expires,current}]}`.
  Timestamps are Unix milliseconds. No token hashes or tokens are returned.
- POST `/auth/sessions/revoke` `{sessionId}` → `{ok:true}`; own sessions only.
- Session expiry 30 days, maximum 30 live sessions/account. Errors:
  401 AUTH_EXPIRED; 403 CSRF_INVALID; 429 SESSION_LIMIT/EMAIL_RETRY/EMAIL_LIMIT.
- Email provider protection: global 20 delivery attempts/rolling5 minutes,
  conservative 900 attempts/rolling31 days. Persistent across restarts;
  429 EMAIL_PROVIDER_LIMIT or MAIL_BUDGET_LIMIT plus Retry-After. Failed SMTP
  attempts count toward this budget. SMTP supports TLS465/1127 or mandatory
  STARTTLS587/1126 with certificate verification, no plaintext fallback.

## Teacher MFA

Production policy update, owner instruction 27 October 2026: separate
Authenticator is disabled. Default requireTeacherMfa=false, mfaRequired=false,
mfaEnabled=false; existing teacher web/native sessions have full role-based
access without enrollment. /auth/mfa/* returns404 in this production policy.
The historical MFA contract below is retained for compatibility tests that
explicitly opt into the former policy, not as a required product workflow.

All session/login/claimOwner responses additionally contain top-level
`mfaEnabled:boolean,mfaRequired:boolean`. Students return false/false.
Claiming teacher ownership creates a partial session: teacher API and media
return 403 MFA_REQUIRED until enrollment or MFA verification. Session/logout/
device and MFA endpoints remain available. Legacy teacher bootstrap remains
available during migration; it is not silently disabled by claimOwner.

- POST `/auth/mfa/setup` `{}` → `{secret,otpauthUri}` (only authenticated teacher,
  only before enrollment, 10-minute enrollment lifetime).
- POST `/auth/mfa/confirm` `{code}` → fresh session response plus
  `recoveryCodes:[10 strings]`, shown once; old current session is revoked.
- POST `/auth/mfa/verify` `{code}` (TOTP or recovery code) → fresh session,
  mfaRequired=false; old current session is revoked.
- POST `/auth/mfa/disable` `{code}` → fresh partial session, all prior sessions
  revoked. Requires re-enrollment before account API access.
- Cookie POST CSRF applies here too. Maximum5 verification attempts/rolling5min
  per account; error403 MFA_INVALID or429 MFA_RETRY. Replay is rejected.
- MFA secrets are encrypted server-side with domain-separated key derived from
  signingKey by default; no secret is placed in app binary. Recovery codes are
  hashed, one-use. No external QR service receives the secret.

## Yandex / native browser handoff

GET `/auth/yandex/start?client=web` redirects to Yandex with server-generated
state, browser-bound HttpOnly cookie and server PKCE S256. Native adds
`client=native&codeChallenge=<S256(base64url(codeVerifier))>` (43 chars).
GET `/auth/yandex/callback` verifies state+binding and exchanges server-side.
For native it redirects only to `https://sadzvuka.ru/auth/app?code=<one-use-code>`;
this is not a bearer token. Handoff expires after 60 seconds.
POST `/auth/native/exchange` `{code,codeVerifier}` → native authenticated session
shape. Replay/expiry/wrong verifier returns AUTH_EXPIRED. No Yandex token or
client secret enters the app or URL. Web callback redirects `/#/` with cookie.

## Existing /api integration and teacher actions

Requests without body.key use cookie/native session; body.key retains legacy
authorization during migration. `claimOwner` additionally requires a verified
current account session with headers and the existing legacy teacher key.

- library → existing `{role,preferences,students}` plus `account:{id,email,nickname,role}`
  and `ownIds:[individualFolderId...]`; ownId is first individual, if any.
  Account library always includes every granted/inherited space, including when
  includeSpaces is absent; unbound account students=[] and ownIds=[]. Teacher
  still sees legacy keys; student never receives keys of other people/groups.
- listAccounts (teacher) → `{accounts:[{id,email,nickname,role,folderIds,spaces:[{id,name,kind}]}]}`.
  folderIds are explicit bindings, spaces are effective accessible spaces.
- bindAccountSpaces (teacher) `{accountId,folderIds}` → `{ok:true}`; replaces
  explicit bindings atomically, validates all IDs; individual bindings inherit
  current legacy memberships. Archive and session revocation apply to all media.
- claimOwner `{key:<legacy-teacher-key>}` plus current verified account headers →
  fresh authenticated session response (rotated session). No email-based promotion.
- createInvitation (teacher) `{folderIds,expiresIn?,targetEmail?|targetAccountId?}` → `{invitationCode,expiresAt}`;
  TTL seconds default 86400, maximum 604800. Student role only.
  At least one recipient required; accept requires matching verified account ID
  and/or verified email (both if both supplied). Forwarding cannot steal a grant.
- acceptInvitation (account) `{invitationCode}` → `{ok:true}`; one-use atomic grant.
- spaceLink `{folder}` → `{href:'https://sadzvuka.ru/#/space/<alias>'}` for
  account and legacy callers; no key in new URL. Existing URLs remain valid.

Effective grants re-evaluate memberships/archive on each request. On legacy
setSpaceMembers, an explicitly excluded individual's accounts lose stale direct
group grant only if none of their other individual bindings remain members.
Independent group-only accounts retain separately assigned access.
Each individual space may belong to only one student account; another binding
returns409 INDIVIDUAL_ALREADY_LINKED. Persistent legacy_account_links remain
after unbinding so the old personal key cannot bypass account grant revocation.
Teacher-controlled ownership transfer is a separate future flow.

`finishMigration` requires MFA-verified teacher account, no body.key, and
`confirm:true`; it disables legacy key authentication persistently. This action
must not be invoked before new links are distributed and checked. It does not
disable GitHub Pages or delete materials.

## Limits

All account sessions share stable account principal. API: 180/min and 10/sec
for both roles, global 50/sec burst100. Media: 600/min,20/sec,6 active/account
including max2 downloads, global40; actual bytes charged including Range and
cancellation, HEAD has no byte charge. Shared transfer4MiB/sec/account.
Upload max1GiB/file,2 active/account,4 global,60files/hour,200/day,
2GiB/hour,8GiB/day. Downloads student2GiB/hour8GiB/day;
teacher4GiB/hour16GiB/day. Heavy audio global1. Rate/quota429 includes Retry-After.
Changing IP/session/ticket/download flag must not reset the account budget.
Media bytes all count regardless of disposition; full non-Range GETs occupy
download slots, signed download:true tickets also do. HEAD counts requests but
not bytes. Clients can request url/renderAudio download:true to classify a
download. Daily upload count/bytes are persistent and failed transfers count
their received bytes. Upload tickets pin existing blob/modified revision and
reject stale overwrite with409 FILE_VERSION_CONFLICT. Account-linked legacy
keys share account quotas. Per-second quota buckets are conservative by <1s.

Provider setup and deployment are separate: capabilities remain false until
server-side email/Yandex providers are configured. Legacy auth is not disabled.
