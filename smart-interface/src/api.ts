// Typed client for smart-infra. The frontend never talks to Smart directly —
// no credentials, no upstream quirks in the browser.
//
// Session handling matches the dashboard's shared axios instance: every request
// carries the Bearer token and the X-Country tenant header, an expired JWT is
// renewed once from the refresh token and the request replayed, and only a
// genuinely dead session clears storage and returns to the login screen.

import { clearSessionAndRedirect, getAuthToken, getCountry, renewAccessToken } from './authSession'

const BASE = import.meta.env.VITE_API_URL ?? 'http://localhost:3001'

export class ApiError extends Error {
  code: string
  httpStatus: number

  constructor(message: string, code: string, httpStatus: number) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.httpStatus = httpStatus
  }
}

export interface Session {
  sessionId: number
  patientNumber: string
  visitNumber: string
  sessionType: string
  status: 'ACTIVE' | 'CLOSED'
  activatedAt: string
  expiresAt: string | null
}

export interface Benefit {
  id: number | null
  spId: number
  poolNr: string
  description: string
  amount: number
  claimable: boolean
  billingStatus: string
  groups: { code: string; name: string }[]
}

export interface Eligibility {
  member: {
    name: string
    memberNumber: string
    schemeName: string
    schemeCode: string
    plan: string
    coverExpiry: string
    gender: string
    dob: string
    sessionType: string
    currency: string
    vipMessage: string
  }
  benefits: Benefit[]
}

export interface Copayment {
  // Smart returns null liberally for unset fields (e.g. a FIXED-type rule
  // with no amount configured, or vice versa for PERCENTAGE).
  amount: number | null
  type: string // PERCENTAGE | FIXED
  is_copay_per_visit?: boolean
  paid_amount?: number | null
}

export interface DraftLine {
  itemCode: string
  itemName: string
  serviceGroup: string
  quantity: number
  unitPrice: number
}

export interface DraftDiagnosis {
  code: string
  name: string
  codingStandard?: string
  isPrimary: boolean
}

export interface ClaimDraft {
  invoiceNumber: string
  /** Selected benefit — `id` is the real identity; poolNr is the fallback when id is absent. */
  benefitId: number | null
  benefitPoolNr: string
  doctorName?: string
  etimsNumber?: string
  etimsQrcode?: string
  lines: DraftLine[]
  diagnoses: DraftDiagnosis[]
}

/** Bill pre-filled from the HMIS dashboard export (keyed on the ticket/visit number). */
export interface HmisDraft {
  invoiceNumber: string
  doctorName: string
  lines: DraftLine[]
  diagnoses: (DraftDiagnosis & { codingStandard: string })[]
}

export interface SubmissionResult {
  submitted: true
  idempotencyKey: string
  grossAmount: number
  insurerAmount: number
  cashAmount: number
  repeated: boolean
}

export interface PrintGate {
  decision: 'PRINT_ALLOWED' | 'RETRIEVE_REQUIRED' | 'RESUBMIT_REQUIRED'
  claimStatus: string
  payerName: string
  schemeName: string
  amount: number
  invoiceNumber: string
  visitNumber: string
}

export interface Features {
  country: string
  features: Record<string, boolean>
}

/** Auth + tenant headers, exactly what the axios request interceptor attaches. */
function headers(token: string | null, hasBody: boolean): Record<string, string> {
  const h: Record<string, string> = { 'X-Country': getCountry() }
  if (hasBody) h['Content-Type'] = 'application/json'
  if (token) h.Authorization = `Bearer ${token}`
  return h
}

async function send(
  method: 'GET' | 'POST',
  path: string,
  payload: string | undefined,
  token: string | null,
): Promise<Response> {
  try {
    return await fetch(`${BASE}/v1${path}`, {
      method,
      headers: headers(token, payload !== undefined),
      body: payload,
    })
  } catch (e) {
    throw new ApiError(`Cannot reach smart-infra at ${BASE} (${(e as Error).message}).`, 'NETWORK', 0)
  }
}

async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const payload = body !== undefined ? JSON.stringify(body) : undefined
  let res = await send(method, path, payload, getAuthToken())

  // Expired JWT: renew once (single-flight, so concurrent 401s share one
  // refresh) and replay. A failed renewal means there is no session left.
  if (res.status === 401) {
    const renewed = await renewAccessToken()
    if (!renewed) {
      clearSessionAndRedirect('Your session has expired. Please sign in again.')
      throw new ApiError('Your session has expired. Please sign in again.', 'UNAUTHENTICATED', 401)
    }
    res = await send(method, path, payload, renewed)
  }

  const json = (await res.json().catch(() => ({}))) as {
    data?: T
    error?: { code: string; message: string }
  }
  if (!res.ok || json.error) {
    throw new ApiError(
      json.error?.message ?? `Request failed (HTTP ${res.status})`,
      json.error?.code ?? 'UNKNOWN',
      res.status,
    )
  }
  return json.data as T
}

export const api = {
  activate: (patientNumber: string, visitNumber: string) =>
    call<Session>('POST', '/sessions/activate', { patientNumber, visitNumber }),
  getSession: (id: number) => call<Session>('GET', `/sessions/${id}`),
  eligibility: (id: number) => call<Eligibility>('GET', `/sessions/${id}/eligibility`),
  copayment: (id: number, benefitId: number) =>
    call<Copayment>('GET', `/sessions/${id}/copayment?benefitId=${benefitId}`),
  claimDraft: (id: number) => call<HmisDraft>('GET', `/sessions/${id}/claims/draft`),
  submitClaim: (id: number, draft: ClaimDraft) =>
    call<SubmissionResult>('POST', `/sessions/${id}/claims`, draft),
  printGate: (id: number, invoiceNumber: string) =>
    call<PrintGate>('GET', `/sessions/${id}/claims/${encodeURIComponent(invoiceNumber)}/print-gate`),
  close: (id: number) => call<Session>('POST', `/sessions/${id}/close`),
  features: () => call<Features>('GET', '/meta/features'),
}

export default api
