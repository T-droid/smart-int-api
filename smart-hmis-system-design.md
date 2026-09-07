# Smart ↔ HMIS System Design

**Projects:** `smart-infra` (NestJS backend) · `smart-interface` (React frontend)
**Sources reconciled:** SMART & HMIS Provider API Integration Documentation v0.2.1 (Jan 2025) · `smart-hmis-integration-flow.html` (reconciled system-flow doc) · `SMARTLINK PRO STAGING WITH EXTERNAL VENDORS` Postman collection · SmartLink-Pro staging environment sheet.
**Rule of precedence:** where the January spec and the later artefacts disagree, the later artefacts win (they describe the running system).

---

## 0 · Ground truth this design is built on

| Fact | Consequence |
|---|---|
| Only **7 of 18** Smart endpoints are live on staging (`sl.smartapplicationsgroup.org/smartlink-pro-bk`, provider-key `SKSP_3194`): `POST /oauth/token`, `GET /api/visit`, `PUT /api/visit/:id/visit-number/:n`, `GET /api/member`, `GET /api/copayment`, `POST /api/claims`, `GET /api/claim-status` | The 7 live calls carry a complete outpatient visit end-to-end. Everything else (sbb-rules, preauth, attachments, clinic-record, requests, admission, discharge, interim-claim, close-session, new-mapping) is **specified-but-stubbed** behind feature flags — designed for now, buildable later without rework. |
| Token call uses **HTTP Basic auth** (`client_id:client_secret`) + urlencoded `grant_type=password, username, password` (Postman-confirmed) | `SmartAuthService` implements Basic + password grant, not body client credentials as the PDF implies. |
| Field spec: send `pre_authorization: []` and `preauth_overrides: []` **empty this phase** | Claim builder hard-codes empty arrays; local pre-auth audit trail still recorded in our DB for later. |
| HMIS builds **payment modifier type 0 only** (cash for gross > benefit balance). Types 1/2/5/6 are applied inside Smart | Claim builder computes only the cash-excess split. No copay/NHIF/discount editors in the UI. |
| `session_id` is **mandatory at claim root** (spec omits it; sample carries it) | Claim builder injects it from the session record. |
| Diagnosis flag is **`is_primary`** (not `primary`) | DTOs use `is_primary`. |
| Copay must come from **`/api/copayment`**, keyed by **`benefits[].id`** (not pool number); `has_copay`/`co_pay_amount` on member are dropped by the field spec | Eligibility module exposes `benefit.id`; UI fetches copay per selected benefit; member copay fields ignored. |
| `benefits[].billing_status` (Available / Cancelled / Billed) is a second status axis | Only `Available` benefits are selectable. |
| `location_code` = numeric `location_id` of the Smart billing PC that forwarded the card; `location_name`, `sp_id` echoed from the forwarded payload — **never invented by the HMIS** | Field-provenance map in the claim builder; these values are captured at eligibility time and round-tripped. |
| `policy_currency` arrives as ISO numeric (`404`); claim expects `KES` | Currency mapping table in the egress layer. |
| Invoices carry `etims_number` / `etims_qrcode` (KRA e-invoicing) — Kenya only, null elsewhere | `COUNTRY` env drives this. |
| Member query param appears as `PatientNumber` (capital P) in the working sample vs `patientNumber` in the spec | Egress gateway sends the working casing; alias-tolerant response parsing. Verify with Smart. |
| `patient_dob` "not always correct" per field spec | Displayed but never used for logic. |
| Environment sheet credentials circulate in plain text — and they currently sit in `smart-interface/.env`, where Vite would **bake them into the public browser bundle** | Credentials move to `smart-infra/.env` (server-side only). The frontend keeps a single `VITE_API_URL`. Rotate before production. |

---

## 1 · Architecture

The frontend never talks to Smart. `smart-infra` is a **backend-for-frontend**: it owns credentials, session state, retries, envelope quirks, and the claim-JSON assembly; it exposes a small, clean, screen-shaped API that `smart-interface` (and later the HMIS itself) consumes.

```mermaid
flowchart LR
  SL[SmartLink terminal\ncard read + forward,\nbill retrieve] -.creates session.-> SAPI[Smart Provider API\nsl.smartapplicationsgroup.org/smartlink-pro-bk]
  UI[smart-interface\nReact billing UI] -->|REST /v1, JSON| BFF[smart-infra\nNestJS BFF]
  BFF -->|OAuth2 bearer + provider-key| SAPI
  SAPI --- PAYER[Insurer / scheme\nrules · copay · pre-auth]
  HMIS[(HMIS core\nvisits · invoices)] <-->|embeds / calls| UI
```

Why a BFF (vs the browser calling Smart directly, as in the earlier prototype):

1. **Credentials stay server-side** — the current frontend `.env` leak is structural, not accidental, if the browser is the caller.
2. **State** — session lifecycle (24 h outpatient expiry), idempotent claim submission, and print-gate polling need a place to live that survives a page refresh.
3. **Quirk absorption** — envelope `ERROR` on HTTP 200, `PatientNumber` casing, currency `404→KES`, field provenance: handled once, in one place.
4. **Stub surface** — planned endpoints return a typed `FEATURE_NOT_PROVISIONED` from our API, so the UI can build against the final contract today.

---

## 2 · Backend — `smart-infra` module design

```mermaid
flowchart TB
  subgraph http [HMIS-facing HTTP layer]
    SC[SessionsController]
    EC[EligibilityController]
    CC[ClaimsController]
    XC[Stub controllers\nitems · preauth · clinical · inpatient · mapping]
  end
  subgraph domain [Feature modules]
    SM[SessionModule\nstate machine + repository]
    EM[EligibilityModule\nmember · benefits · copay]
    CM[ClaimModule\nbuilder · submit · print gate]
  end
  subgraph egress [Smart egress - the ONLY code that talks to Smart]
    AU[SmartAuthService\nBasic + password grant,\ncache, single-flight, 401 refresh]
    HT[SmartHttpService\nheaders · envelope · retry]
    EP[endpoints.ts\ncatalogue of all 18, feature-flagged]
    MP[mappers.ts\ncurrency map · field aliases]
  end
  subgraph common [Cross-cutting]
    CFG[ConfigModule - zod env schema]
    ERR[Error codes + exception filter]
    ENV2[Response envelope interceptor]
    COR[Correlation-id middleware]
    IDem[Idempotency store]
  end
  SC --> SM
  EC --> EM
  CC --> CM
  SM --> HT
  EM --> HT
  CM --> SM
  CM --> EM
  CM --> HT
  HT --> AU
  HT --> EP
  HT --> MP
```

### 2.1 Smart egress layer (`src/smart/`)

| File | Responsibility |
|---|---|
| `contracts/endpoints.ts` | Single catalogue of all 18 upstream endpoints: `{id, method, path, feature?}`. `buildPath()` throws on a missing `:param`. Calling a `feature`-gated endpoint with the flag off throws `FeatureNotProvisionedError` before any network I/O. |
| `contracts/envelope.ts` | Smart's `{code, message, response_type: SUCCESS\|WARNING\|ERROR, content, object_type}` wrapper. **Success is read from the body, never the HTTP status** — `ERROR` arrives with HTTP 200. Non-enveloped bodies pass through raw. |
| `auth/smart-auth.service.ts` | `POST /oauth/token` with Basic auth (`SMART_CLIENT_ID:SMART_CLIENT_SECRET`) + urlencoded password grant (`SMART_USERNAME`, `SMART_PASSWORD`) + `provider-key` header. Token cached with expiry margin; **single-flight** (concurrent callers share one refresh); `invalidate()` on 401. |
| `http/smart-http.service.ts` | The only place HTTP to Smart happens. Adds `Authorization: Bearer`, `provider-key`, `accept-language`. On 401: invalidate → refresh → replay **once**. Retries network faults and 5xx (not 501) with jittered backoff. Classifies the envelope and throws typed `SmartApiError{code, responseType, httpStatus, retryable}`. |
| `mappers.ts` | `currencyToAlpha('404') → 'KES'` (table, extensible for UG/SS). Alias-tolerant readers for fields whose casing differs between spec and live samples (`patientNumber`/`PatientNumber`, session-id keys). |

### 2.2 Session module (`src/session/`)

State machine (pure, I/O-free — unit-testable):

```mermaid
stateDiagram-v2
  [*] --> PENDING : SmartLink forwards card\n(session created upstream)
  PENDING --> ACTIVE : PUT visit-number\n(bind HMIS visit)
  ACTIVE --> ACTIVE : re-bind before every\nclaim upload (mandatory)
  ACTIVE --> CLOSED : close session\n(local always · upstream when flag on)
  PENDING --> EXPIRED : outpatient 24h\nfrom openedAt
  ACTIVE --> EXPIRED : outpatient 24h\nfrom openedAt
  CLOSED --> [*]
  EXPIRED --> [*]
```

- `Session` record: `{sessionId, patientNumber, visitNumber, sessionType, status, openedAt, activatedAt, forwarded: {locationId, locationName, spId, providerKey…}}` — the **forwarded block is captured once and round-tripped into the claim** (field provenance, §2.4).
- Outpatient expiry anchors on Smart's `openedAt`, not our activation time. Inpatient sessions don't auto-expire.
- `activateVisit(patientNumber, visitNumber)`: bounded poll of `GET /api/visit?sessionStatus=PENDING`; empty ⇒ `CARD_NOT_FORWARDED` (UI shows "Please read and forward the card on SmartLink").
- `rebindBeforeUpload(sessionId)`: mandatory re-`PUT visit-number` invoked by the claim pipeline.
- **Repository port** (`SessionRepository` interface) with an in-memory implementation now; swap to Postgres/Redis later without touching the domain. (Phase 1: in-memory is acceptable — sessions are short-lived and recoverable from `GET /api/visit?sessionStatus=ACTIVE`.)
- Close: marks local state `CLOSED` always; calls upstream `PUT /api/visit/:id/close-session` only when `FEATURE_CLOSE_SESSION=true` (endpoint is planned, and the doc flags two conflicting paths — confirm with Smart).

### 2.3 Eligibility module (`src/eligibility/`)

- `getEligibility(sessionId)` → `GET /api/member` → normalized response:
  - member bio (name, memberNumber, scheme, plan, expiry, gender, dob *display-only*, vipMessage)
  - `benefits[]`: `{id, spId, poolNr, description, amount, claimable, billingStatus, groups[]}` — **`id` is what feeds the copayment call**; only `billingStatus === 'Available'` are selectable
  - the forwarded provenance block is persisted onto the session here
- `getCopayment(benefitId, visitNumber)` → `GET /api/copayment` → `{type: FIXED|PERCENTAGE, amount, isPerVisit, paidAmount}`. This endpoint is **the single source of truth for copay** — member-payload copay fields are ignored. Result is informational for the cashier (Smart applies types 1/2 itself).
- Eligibility is **re-fetched by the claim pipeline** before submission (benefit re-confirm, per spec).

### 2.4 Claim module (`src/claim/`)

**`claim-builder.ts` (pure function — the most-tested code in the repo).** Input: session record + fresh member payload + selected benefit + HMIS invoice draft. Output: the exact Smart claim JSON.

Field provenance (values echoed, never invented):

| Forwarded by Smart | Reappears as |
|---|---|
| `session_id` | `claims.session_id` (root, mandatory) **and** the `sessionId` query param |
| `benefits[].id` | `copayment?benefitId` |
| `benefits[].pool_nr` | `invoices[].pool_number` |
| `location_id` / `location_name` / `sp_id` | `claims.location_code` / `location_name` / `sp_id` |
| `medicalaid_code` | `claims.medicalaid_code` |
| `medicalaid_number` | `claims.member_number` *(renamed in transit — classic miss)* |
| `medicalaid_scheme_code/_name` | `claims.scheme_code` / `scheme_name` |
| `policy_currency` (`404`) | `claims.currency` (`KES`) via mapping |
| `session_type` | `invoices[].service_type` |

Builder rules:

- `gross_amount` = Σ line amounts (line amount = qty × unit price, recomputed server-side, never trusted from the client)
- **Type-0 cash modifier**: if gross > benefit balance ⇒ modifier `{type:"0", amount: gross − balance}`; `amount` (insurer's share) = gross − modifiers. This split is the only modifier the HMIS produces.
- `pre_authorization: []`, `preauth_overrides: []` — empty this phase (field-spec directive)
- Diagnosis entries use `is_primary`; exactly one primary enforced
- `etims_number`/`etims_qrcode` accepted when `COUNTRY=KE`, forced null otherwise
- Validation errors are typed (`BENEFIT_EXHAUSTED` isn't one — the cash split handles excess; but `UNBALANCED_INVOICE`, `NO_PRIMARY_DIAGNOSIS`, `BENEFIT_NOT_AVAILABLE` are)

**`claim.service.ts` — submission pipeline** (orchestrates, in order):

1. `assertUsable(session)` (active, not expired)
2. Re-fetch member → re-confirm selected benefit (still `Available`, balance re-read; balance drop ⇒ `409 BENEFIT_CHANGED` back to the UI)
3. `rebindBeforeUpload(sessionId)` (mandatory re-bind)
4. Build claim JSON → `POST /api/claims?patientNumber&sessionId`
5. Record submission (idempotency key = `visitNumber + invoiceNumber`; a repeat POST with the same key returns the original result instead of double-submitting)

**`print-gate.service.ts`** — maps `GET /api/claim-status` to a **decision**, never a raw status:

| Smart `claim_status` | Gate decision | UI meaning |
|---|---|---|
| `Billed` | `PRINT_ALLOWED` | Member authenticated on SmartLink — print & close |
| `Pending` | `RETRIEVE_REQUIRED` | "Please Retrieve from Smart" on the terminal, poll again |
| `Cancelled` | `RESUBMIT_REQUIRED` | Bill cancelled on SmartLink, nothing deducted — resubmit |

### 2.5 Stub modules (planned upstream endpoints)

`item-rules` (`/api/sbb-rules`) · `preauth` (`POST·GET /api/preauth-request`, `PUT /api/attachment/:id`) · `clinical` (`/api/clinic-record`, `/api/requests`) · `inpatient` (`/api/admission`, `/api/discharge`, `/api/interim-claim`) · `mapping` (`/api/new-mapping`).

Each ships as a controller + DTOs matching the final contract, guarded by a `FeatureFlagGuard`; with the flag off it returns `501 {error: {code: "FEATURE_NOT_PROVISIONED"}}`. The UI builds real screens against these today; flipping the env flag is the only change when Smart provisions them. Note for `new-mapping`: the field spec adds `user_id` and `prov_id` (Smart-issued) — request both before enabling.

### 2.6 HMIS-facing API (what `smart-interface` calls)

One endpoint per screen transition. All responses use a uniform envelope `{data, meta}` / `{error: {code, message, retryable, context}, meta}`.

| # | Endpoint | Does | Upstream calls |
|---|---|---|---|
| 1 | `POST /v1/sessions/activate` `{patientNumber, visitNumber}` | Find pending session, bind visit number | `GET /api/visit` → `PUT visit-number` |
| 2 | `GET /v1/sessions/:id` | Session state (resume after refresh) | — (local; falls back to `GET /api/visit?ACTIVE`) |
| 3 | `GET /v1/sessions/:id/eligibility` | Member bio + normalized benefits | `GET /api/member` |
| 4 | `GET /v1/sessions/:id/copayment?benefitId=` | Copay rule for selected benefit | `GET /api/copayment` |
| 5 | `POST /v1/sessions/:id/claims` | Full submission pipeline (§2.4) | member → visit-number → `POST /api/claims` |
| 6 | `GET /v1/sessions/:id/claims/:invoiceNumber/print-gate` | Gate decision | `GET /api/claim-status` |
| 7 | `POST /v1/sessions/:id/close` | Local close (+ upstream when flagged) | `PUT close-session`* |
| 8 | `GET /v1/meta/features` | Which stub features are on (drives UI nav) | — |
| 9+ | `POST /v1/items/check` · `/v1/preauth` · `/v1/clinical/…` · `/v1/inpatient/…` · `/v1/mappings` | Stubs → `501 FEATURE_NOT_PROVISIONED` | *(planned)* |

### 2.7 Configuration (zod-validated, `smart-infra/.env`)

```
SMART_BASE_URL=https://sl.smartapplicationsgroup.org/smartlink-pro-bk
SMART_PROVIDER_KEY=SKSP_3194
SMART_CLIENT_ID=…            # Basic-auth user for /oauth/token
SMART_CLIENT_SECRET=…
SMART_USERNAME=…             # password-grant body
SMART_PASSWORD=…
SMART_ACCEPT_LANGUAGE=en
COUNTRY=KE                   # KE|UG|SS — drives eTIMS + currency notes
HTTP_TIMEOUT_MS=15000
FEATURE_CLOSE_SESSION=false
FEATURE_SBB_RULES=false
FEATURE_PREAUTH=false
FEATURE_CLINICAL=false
FEATURE_INPATIENT=false
FEATURE_NEW_MAPPING=false
PORT=3000
CORS_ORIGIN=http://localhost:5173
```

The credentials currently in `smart-interface/.env` move here and are deleted from the frontend (Vite inlines any `VITE_`-readable value into the public bundle). Rotate them before production — the environment sheet has circulated in plain text.

### 2.8 Error codes (machine-readable, shared with the frontend)

`CARD_NOT_FORWARDED` · `SESSION_EXPIRED` · `SESSION_NOT_ACTIVE` · `BENEFIT_NOT_AVAILABLE` · `BENEFIT_CHANGED` · `NO_PRIMARY_DIAGNOSIS` · `UNBALANCED_INVOICE` · `DUPLICATE_SUBMISSION` · `FEATURE_NOT_PROVISIONED` · `UPSTREAM_AUTH_FAILED` · `UPSTREAM_ERROR` (carries Smart's envelope code/message) · `UPSTREAM_TIMEOUT` (retryable).

---

## 3 · Frontend — `smart-interface` module design

Talks **only** to `smart-infra`. No Smart credentials, no Smart quirks — those are gone from the browser. `.env` shrinks to `VITE_API_URL=http://localhost:3000`.

```
src/
  api/
    client.ts          fetch wrapper: base URL, {data}/{error} envelope unwrap,
                       typed ApiError{code}, correlation-id header
    types.ts           mirrors smart-infra DTOs (normalized, camelCase)
    endpoints.ts       one function per /v1 endpoint
  hooks/
    useApiCall.ts      {data, loading, error, run} for any endpoint fn
    usePoll.ts         interval polling with cap (print gate)
  components/          Stepper · StatusBanner · Field · DataTable (shared css)
  features/
    billing/           the outpatient wizard (primary surface)
      flowReducer.ts   wizard state + guards (useReducer, no state lib)
      steps/
        StepActivate      patient no. + HMIS visit no. → POST /sessions/activate
        StepEligibility   bio card · benefit picker (Available only) · copay info
        StepBill          invoice lines + diagnosis (is_primary radio) ·
                          live cash-split preview (gross vs benefit → type-0)
        StepSubmit        summary + claim preview → POST /claims
                          (handles 409 BENEFIT_CHANGED → back to eligibility)
        StepPrintGate     poll print-gate → PRINT_ALLOWED | RETRIEVE_REQUIRED |
                          RESUBMIT_REQUIRED (→ back to StepBill, bill kept)
        StepClose         POST /close → reset for next patient
    inpatient/  clinical/  mapping/   stub screens, shown only when
                                      GET /v1/meta/features enables them
  App.tsx              shell: tabs driven by the features endpoint
```

Design decisions:

- **Wizard collapses to 6 steps** (activation is one screen now — the backend does fetch-pending + bind in one call).
- **Error rendering is code-driven**: `CARD_NOT_FORWARDED` → "Please read & forward the card on SmartLink, then retry"; `RETRIEVE_REQUIRED` → "Please Retrieve from Smart"; raw upstream messages shown verbatim under the friendly line.
- **Session resume**: on load, if a `sessionId` is in `sessionStorage`, `GET /v1/sessions/:id` restores the wizard position — a page refresh mid-bill doesn't strand the cashier.
- **No settings screen for credentials** (they're server-side). A small diagnostics view can show `GET /v1/meta/features` + backend health.
- Stub tabs render their final forms but submit into `501 FEATURE_NOT_PROVISIONED`, displayed honestly as "awaiting Smart provisioning".

---

## 4 · End-to-end flows

### 4.1 Activation + eligibility

```mermaid
sequenceDiagram
  participant C as Cashier (UI)
  participant B as smart-infra
  participant S as Smart API
  Note over C: Card already read & forwarded on SmartLink
  C->>B: POST /v1/sessions/activate {patientNumber, visitNumber}
  B->>S: GET /api/visit?patientNumber&sessionStatus=PENDING
  alt no pending session
    B-->>C: 409 CARD_NOT_FORWARDED ("forward the card, retry")
  else session found
    B->>S: PUT /api/visit/{id}/visit-number/{visitNumber}
    B-->>C: session {id, ACTIVE, type, expiresAt}
    C->>B: GET /v1/sessions/{id}/eligibility
    B->>S: GET /api/member
    B-->>C: bio + benefits[] (Available only selectable)
    C->>B: GET /v1/sessions/{id}/copayment?benefitId
    B->>S: GET /api/copayment
    B-->>C: copay rule (informational)
  end
```

### 4.2 Claim submission + print gate

```mermaid
sequenceDiagram
  participant C as Cashier (UI)
  participant B as smart-infra
  participant S as Smart API
  participant T as SmartLink terminal
  C->>B: POST /v1/sessions/{id}/claims {invoice draft, benefitId}
  B->>S: GET /api/member (benefit re-confirm)
  B->>S: PUT visit-number (mandatory re-bind)
  B->>B: build claim JSON (provenance map, type-0 split,\nempty preauth, session_id, KES, eTIMS)
  B->>S: POST /api/claims?patientNumber&sessionId
  B-->>C: submitted {idempotencyKey}
  Note over T: Cashier presses Retrieve; member authenticates
  loop poll (10s, capped)
    C->>B: GET /v1/…/print-gate
    B->>S: GET /api/claim-status?invoiceNumber&visitNumber
    B-->>C: RETRIEVE_REQUIRED | PRINT_ALLOWED | RESUBMIT_REQUIRED
  end
  alt PRINT_ALLOWED
    C->>C: print invoice
    C->>B: POST /v1/sessions/{id}/close
  else RESUBMIT_REQUIRED
    C->>B: POST /v1/sessions/{id}/claims (same key ⇒ safe repeat)
  end
```

---

## 5 · Build order

**Phase A — backend spine** (`smart-infra`)
1. Config module (zod env) + common (envelope, error codes, correlation, exception filter)
2. Smart egress: endpoints catalogue → auth service → http service → mappers *(unit tests: envelope classification, 401 replay, currency map)*
3. Session module: state machine (pure, tested) → repository port + in-memory impl → activate/rebind/close
4. Eligibility module (member normalization, copayment)
5. Claim module: builder (pure, golden-file tested against the Postman sample payload) → submission pipeline → print gate
6. Stub modules + feature flags + `/v1/meta/features`

**Phase B — frontend** (`smart-interface`)
1. API client + types + hooks
2. Billing wizard (reuse the proven v1 wizard patterns: reducer, stepper, editors — now thin, since validation and assembly moved server-side)
3. Print-gate polling + resubmit path, session resume
4. Stub tabs + features-driven nav

**Phase C — staging smoke test**
Token → activate with a TEST patient forwarded on the staging SmartLink → eligibility → minimal 1-line claim → print gate to `Billed`. This is the acceptance gate before any Phase-2 (preauth/inpatient) work.

---

## 6 · Open questions for Smart (blocking nothing, but confirm early)

1. `GET /api/member` query casing — `PatientNumber` vs `patientNumber` (build sends the working sample's casing).
2. `close-session` — two paths documented, absent from the environment sheet: which path, and when provisioned?
3. Modifier type 3 (tier cash) — treat as withdrawn?
4. `admission` in the claim — object (sample) vs array (spec); irrelevant while inpatient is stubbed, needed before Phase 2.
5. `new-mapping` — issue `user_id` and `prov_id`.
6. Credential rotation for the staging pair now circulating in plain text.
