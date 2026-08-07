import type { FeatureName } from '../../config/app-config.service';

export interface SmartEndpoint {
  /** Stable identifier used in logs, metrics and SmartApiError. */
  readonly id: string;
  readonly method: 'GET' | 'POST' | 'PUT';
  readonly path: string;
  /** Absent for the seven endpoints provisioned in the dev environment. */
  readonly feature?: FeatureName;
}

const define = <T extends Record<string, SmartEndpoint>>(map: T): T => map;

/**
 * The complete upstream catalogue. Domain gateways reference these constants;
 * no path string is written anywhere else in the codebase, which is what makes
 * a base-URL or casing change a one-file edit.
 *
 * Ordered as they occur in a visit.
 */
export const SmartEndpoints = define({
  token: { id: 'auth.token', method: 'POST', path: '/oauth/token' },

  // --- session ------------------------------------------------------------
  findPendingVisit: {
    id: 'visit.findPending',
    method: 'GET',
    path: '/api/visit',
  },
  bindVisitNumber: {
    id: 'visit.bindNumber',
    method: 'PUT',
    // :id is the session id, :visitNumber the hospital's own visit number.
    path: '/api/visit/:id/visit-number/:visitNumber',
  },
  closeSession: {
    id: 'visit.closeSession',
    method: 'PUT',
    path: '/api/visit/:id/close-session',
    feature: 'closeSession',
  },

  // --- eligibility --------------------------------------------------------
  member: { id: 'member.get', method: 'GET', path: '/api/member' },
  copayment: { id: 'copayment.get', method: 'GET', path: '/api/copayment' },

  // --- item rules and pre-authorisation -----------------------------------
  sbbRules: {
    id: 'items.sbbRules',
    method: 'POST',
    path: '/api/sbb-rules',
    feature: 'sbbRules',
  },
  raisePreauth: {
    id: 'preauth.raise',
    method: 'POST',
    path: '/api/preauth-request',
    feature: 'preauth',
  },
  readPreauth: {
    id: 'preauth.read',
    method: 'GET',
    path: '/api/preauth-request',
    feature: 'preauth',
  },
  preauthAttachment: {
    id: 'preauth.attachment',
    method: 'PUT',
    path: '/api/attachment/:preauthRequestId',
    feature: 'preauth',
  },

  // --- clinical events ----------------------------------------------------
  clinicRecord: {
    id: 'clinical.record',
    method: 'POST',
    path: '/api/clinic-record',
    feature: 'clinical',
  },
  clinicalRequests: {
    id: 'clinical.requests',
    method: 'POST',
    path: '/api/requests',
    feature: 'clinical',
  },
  admission: {
    id: 'clinical.admission',
    method: 'POST',
    path: '/api/admission',
    feature: 'clinical',
  },
  discharge: {
    id: 'clinical.discharge',
    method: 'POST',
    path: '/api/discharge',
    feature: 'clinical',
  },

  // --- claims -------------------------------------------------------------
  submitClaim: { id: 'claim.submit', method: 'POST', path: '/api/claims' },
  readClaim: { id: 'claim.read', method: 'GET', path: '/api/claims' },
  claimStatus: { id: 'claim.status', method: 'GET', path: '/api/claim-status' },
  interimClaim: {
    id: 'claim.interim',
    method: 'POST',
    path: '/api/interim-claim',
    feature: 'interimClaim',
  },

  // --- item mapping -------------------------------------------------------
  newMapping: {
    id: 'mapping.new',
    method: 'POST',
    path: '/api/new-mapping',
    feature: 'newMapping',
  },
} satisfies Record<string, SmartEndpoint>);

export type SmartEndpointName = keyof typeof SmartEndpoints;

/**
 * Substitutes `:param` segments. Throws rather than sending a literal ":id"
 * upstream, which Smart would answer with an opaque 404.
 */
export function buildPath(
  endpoint: SmartEndpoint,
  params: Record<string, string | number> = {},
): string {
  return endpoint.path.replace(
    /:([A-Za-z][A-Za-z0-9_]*)/g,
    (_, name: string) => {
      const value = params[name];
      if (value === undefined || value === null || value === '') {
        throw new Error(`Missing path parameter "${name}" for ${endpoint.id}`);
      }
      return encodeURIComponent(String(value));
    },
  );
}
