// authSession.ts — session helpers for the Smart cashier flow.
//
// The dashboard keeps the equivalent helpers in src/api/authSession.ts and the
// axios request interceptor reads them there. This app is a standalone Vite
// build, so it carries its own copy with the same surface:
// getAuthToken / getCountry / renewAccessToken / clearSessionAndRedirect.
//
// The storage keys and the refresh endpoint below MUST match the dashboard —
// both apps share one login. Override per environment rather than editing the
// defaults.

const AUTH_BASE = import.meta.env.VITE_AUTH_URL ?? import.meta.env.VITE_API_URL ?? 'http://localhost:3000'
const REFRESH_PATH = import.meta.env.VITE_AUTH_REFRESH_PATH ?? '/auth/refresh'
const LOGIN_URL = import.meta.env.VITE_LOGIN_URL ?? '/login'

const TOKEN_KEY = 'authToken'
const REFRESH_KEY = 'refreshToken'
const COUNTRY_KEY = 'country'
/** Shown on the login screen after an expired session bounces the user out. */
const LOGOUT_MESSAGE_KEY = 'logoutMessage'

const DEFAULT_COUNTRY = 'KE'

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

export function getAuthToken(): string | null {
  return read(TOKEN_KEY)
}

export function getRefreshToken(): string | null {
  return read(REFRESH_KEY)
}

/** Tenant header. Falls back to the default country so an unset key never sends `X-Country: null`. */
export function getCountry(): string {
  return read(COUNTRY_KEY) ?? DEFAULT_COUNTRY
}

export function setAuthToken(token: string): void {
  try {
    localStorage.setItem(TOKEN_KEY, token)
  } catch {
    /* storage unavailable — the token still lives in this tab's renewal result */
  }
}

/** Drop the session and return to the login screen with a reason to show. */
export function clearSessionAndRedirect(message: string): void {
  try {
    localStorage.removeItem(TOKEN_KEY)
    localStorage.removeItem(REFRESH_KEY)
    localStorage.setItem(LOGOUT_MESSAGE_KEY, message)
  } catch {
    /* nothing to clear */
  }
  window.location.assign(LOGIN_URL)
}

// Single-flight guard. Two concurrent 401s must not both spend the refresh
// token: on a rotating refresh token the second call fails and logs the user
// out while the session is still valid. Every caller awaits the same promise.
let inFlight: Promise<string | null> | null = null

/**
 * Renew the access token from the refresh token.
 * Resolves to the new token, or null when there is no session left to recover.
 */
export function renewAccessToken(): Promise<string | null> {
  if (inFlight) return inFlight

  inFlight = (async () => {
    const refreshToken = getRefreshToken()
    if (!refreshToken) return null

    try {
      const res = await fetch(`${AUTH_BASE}${REFRESH_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Country': getCountry() },
        body: JSON.stringify({ refreshToken }),
      })
      if (!res.ok) return null

      const json = (await res.json().catch(() => ({}))) as {
        data?: { accessToken?: string; token?: string }
        accessToken?: string
        token?: string
      }
      const token = json.data?.accessToken ?? json.data?.token ?? json.accessToken ?? json.token
      if (!token) return null

      setAuthToken(token)
      return token
    } catch {
      // Network failure during renewal — treat as unrecoverable for this attempt.
      return null
    }
  })().finally(() => {
    inFlight = null
  })

  return inFlight
}
