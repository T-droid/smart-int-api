import axios from 'axios';
import type { AppConfigService } from '../../config/app-config.service';
import { SmartAuthService } from './smart-auth.service';

jest.mock('axios');

const mockedAxios = axios as jest.Mocked<typeof axios>;

/**
 * The token request format is not in the documentation pack and was recovered
 * by probing the dev environment. Every wrong variant — JSON body, credentials
 * in the body, no grant_type — is answered with a bare 401 carrying no message,
 * which is indistinguishable from bad credentials. These tests are the only
 * record of what actually works.
 */
describe('SmartAuthService token request', () => {
  const config = {
    smart: {
      baseUrl: 'https://smart.example/api',
      providerKey: 'SKSP_0000',
      acceptLanguage: 'en',
      timeoutMs: 15_000,
      retryAttempts: 0,
      retryBaseMs: 100,
      tokenSkewSeconds: 60,
    },
    smartCredentials: {
      clientId: 'provider-api',
      clientSecret: 'shhh',
      username: 'user@example.com',
      password: 'pa$$word$with$dollars',
    },
  } as AppConfigService;

  let request: jest.Mock;

  /** Typed view of the config object handed to axios for the Nth call. */
  const sentOn = <T>(call = 0): T =>
    (request.mock.calls as unknown as T[][])[call][0];

  beforeEach(() => {
    jest.clearAllMocks();
    request = jest.fn().mockResolvedValue({
      status: 200,
      data: {
        access_token: 'jwt-value',
        expires_in: 604_799,
        token_type: 'bearer',
      },
    });
    mockedAxios.create.mockReturnValue({ request } as never);
  });

  const service = () => new SmartAuthService(config);

  it('sends a form-encoded body, not JSON', async () => {
    await service().getToken();

    const sent = sentOn<{
      data: URLSearchParams;
      headers: Record<string, string>;
    }>();
    expect(sent.data).toBeInstanceOf(URLSearchParams);
    expect(sent.headers['content-type']).toBe(
      'application/x-www-form-urlencoded',
    );
  });

  it('puts the client credentials in Basic auth, never in the body', async () => {
    await service().getToken();

    const sent = sentOn<{
      data: URLSearchParams;
      auth: { username: string; password: string };
    }>();
    expect(sent.auth).toEqual({ username: 'provider-api', password: 'shhh' });
    // In the body they are silently rejected with a bare 401.
    expect(sent.data.get('client_id')).toBeNull();
    expect(sent.data.get('client_secret')).toBeNull();
  });

  it('sends username, password and grant_type in the body', async () => {
    await service().getToken();

    const body = sentOn<{ data: URLSearchParams }>().data;
    expect(body.get('grant_type')).toBe('password');
    expect(body.get('username')).toBe('user@example.com');
    // Round-trips a password containing $ — URLSearchParams encodes it, and
    // config must not have expanded it away before we got here.
    expect(body.get('password')).toBe('pa$$word$with$dollars');
  });

  it('sets provider-key and accept-language on the client', () => {
    service();
    const created = mockedAxios.create.mock.calls[0][0];
    expect(created?.headers).toMatchObject({
      'provider-key': 'SKSP_0000',
      'accept-language': 'en',
    });
  });

  it('caches the token and refreshes only once under concurrency', async () => {
    const auth = service();
    const [a, b, c] = await Promise.all([
      auth.getToken(),
      auth.getToken(),
      auth.getToken(),
    ]);

    // Single-flight: twenty concurrent cashiers must not mean twenty grants.
    expect(request).toHaveBeenCalledTimes(1);
    expect([a, b, c]).toEqual(['jwt-value', 'jwt-value', 'jwt-value']);

    await auth.getToken();
    expect(request).toHaveBeenCalledTimes(1); // served from cache
  });

  it('re-fetches after invalidate(), which is what a 401 triggers', async () => {
    const auth = service();
    await auth.getToken();
    auth.invalidate();
    await auth.getToken();
    expect(request).toHaveBeenCalledTimes(2);
  });
});
