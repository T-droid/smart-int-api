import { ErrorCode } from '../common/errors/error-codes';
import type { SmartApiError } from '../common/errors/integration.error';
import { SmartEndpoints } from '../smart/contracts/endpoints';
import type { SmartHttpService } from '../smart/http/smart-http.service';
import { SessionGateway } from './session.gateway';
import { SessionType } from './domain/session.types';

/**
 * The exact response shape of /api/visit is not in the documentation pack, so
 * the gateway accepts the plausible variants and fails loudly on anything else.
 * These cases are the contract until a real payload sample replaces them.
 */
describe('SessionGateway.findPendingSession', () => {
  const gatewayFor = (content: unknown) => {
    const http = { send: jest.fn().mockResolvedValue(content) };
    return {
      gateway: new SessionGateway(http as unknown as SmartHttpService),
      http,
    };
  };

  it('queries by patient number and PENDING status', async () => {
    const { gateway, http } = gatewayFor([]);
    await gateway.findPendingSession('UHID-9');

    expect(http.send).toHaveBeenCalledWith(SmartEndpoints.findPendingVisit, {
      query: { patientNumber: 'UHID-9', sessionStatus: 'PENDING' },
    });
  });

  it('returns null when nothing is pending — the card was never forwarded', async () => {
    const { gateway } = gatewayFor([]);
    await expect(gateway.findPendingSession('UHID-9')).resolves.toBeNull();
  });

  it('returns null for a null content block', async () => {
    const { gateway } = gatewayFor(null);
    await expect(gateway.findPendingSession('UHID-9')).resolves.toBeNull();
  });

  it('accepts snake_case fields', async () => {
    const { gateway } = gatewayFor([
      {
        session_id: 'sess-1',
        patient_number: 'UHID-9',
        session_type: 'Outpatient',
        created_at: '2026-08-04T08:00:00Z',
      },
    ]);

    await expect(gateway.findPendingSession('UHID-9')).resolves.toEqual({
      sessionId: 'sess-1',
      patientNumber: 'UHID-9',
      sessionType: SessionType.OUTPATIENT,
      openedAt: new Date('2026-08-04T08:00:00Z'),
    });
  });

  it('accepts camelCase fields', async () => {
    const { gateway } = gatewayFor([
      {
        sessionId: 'sess-2',
        patientNumber: 'UHID-9',
        sessionType: 'Inpatient',
      },
    ]);

    await expect(gateway.findPendingSession('UHID-9')).resolves.toMatchObject({
      sessionId: 'sess-2',
      sessionType: SessionType.INPATIENT,
    });
  });

  it('accepts a bare object rather than a list', async () => {
    const { gateway } = gatewayFor({ id: 'sess-3', patient_number: 'UHID-9' });
    await expect(gateway.findPendingSession('UHID-9')).resolves.toMatchObject({
      sessionId: 'sess-3',
    });
  });

  it('assumes Outpatient when the type is absent', async () => {
    // Applying the 24-hour window can only close a session early; assuming
    // Inpatient would leave a stale one open indefinitely.
    const { gateway } = gatewayFor([
      { session_id: 'sess-4', patient_number: 'UHID-9' },
    ]);
    await expect(gateway.findPendingSession('UHID-9')).resolves.toMatchObject({
      sessionType: SessionType.OUTPATIENT,
    });
  });

  it('picks the newest when Smart returns more than one', async () => {
    const { gateway } = gatewayFor([
      {
        session_id: 'old',
        patient_number: 'UHID-9',
        created_at: '2026-08-04T08:00:00Z',
      },
      {
        session_id: 'new',
        patient_number: 'UHID-9',
        created_at: '2026-08-04T09:00:00Z',
      },
    ]);

    await expect(gateway.findPendingSession('UHID-9')).resolves.toMatchObject({
      sessionId: 'new',
    });
  });

  it('ignores an unparseable date rather than failing the activation', async () => {
    const { gateway } = gatewayFor([
      {
        session_id: 'sess-5',
        patient_number: 'UHID-9',
        created_at: 'not a date',
      },
    ]);
    await expect(gateway.findPendingSession('UHID-9')).resolves.toMatchObject({
      openedAt: undefined,
    });
  });

  it('names the observed keys when it cannot find a session id', async () => {
    const { gateway } = gatewayFor([{ visitRef: 'sess-6', patient: 'UHID-9' }]);

    const error = (await gateway
      .findPendingSession('UHID-9')
      .catch((e: SmartApiError) => e)) as SmartApiError;

    expect(error.code).toBe(ErrorCode.UPSTREAM_CONTRACT_VIOLATION);
    // The observed keys are the fastest route to the real contract.
    expect(error.context?.observedKeys).toEqual(['visitRef', 'patient']);
  });
});

describe('SessionGateway writes', () => {
  it('binds the visit number through the path parameters', async () => {
    const http = { send: jest.fn().mockResolvedValue(null) };
    const gateway = new SessionGateway(http as unknown as SmartHttpService);

    await gateway.bindVisitNumber('sess-1', 'V-100');

    expect(http.send).toHaveBeenCalledWith(SmartEndpoints.bindVisitNumber, {
      pathParams: { id: 'sess-1', visitNumber: 'V-100' },
    });
  });

  it('closes by session id', async () => {
    const http = { send: jest.fn().mockResolvedValue(null) };
    const gateway = new SessionGateway(http as unknown as SmartHttpService);

    await gateway.closeSession('sess-1');

    expect(http.send).toHaveBeenCalledWith(SmartEndpoints.closeSession, {
      pathParams: { id: 'sess-1' },
    });
  });
});
