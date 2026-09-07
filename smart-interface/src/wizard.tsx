import { useEffect, useReducer, useRef, useState } from 'react'
import { api, ApiError } from './api'
import type {
  Benefit,
  ClaimDraft,
  Copayment,
  DraftDiagnosis,
  DraftLine,
  Eligibility,
  PrintGate,
  Session,
} from './api'
import { PrintableInvoice } from './invoice'

// ---------- wizard state ----------

const STEPS = ['Activate', 'Eligibility', 'Bill', 'Submit', 'Print gate', 'Close'] as const

interface State {
  step: number
  maxReached: number
  session?: Session
  eligibility?: Eligibility
  benefit?: Benefit
  copay?: Copayment
  invoiceNumber: string
  doctorName: string
  lines: DraftLine[]
  diagnoses: DraftDiagnosis[]
  /** The HMIS dashboard pre-fill has been attempted — don't re-fetch over edits. */
  prefilled?: boolean
  gate?: PrintGate
}

const initial: State = {
  step: 1,
  maxReached: 1,
  invoiceNumber: '',
  doctorName: '',
  lines: [],
  diagnoses: [],
}

type Action =
  | { type: 'PATCH'; patch: Partial<State> }
  | { type: 'GO'; step: number }
  | { type: 'ADVANCE' }
  | { type: 'RESUBMIT' }
  | { type: 'RESET' }

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'PATCH':
      return { ...state, ...action.patch }
    case 'GO':
      return action.step >= 1 && action.step <= state.maxReached ? { ...state, step: action.step } : state
    case 'ADVANCE': {
      const step = Math.min(state.step + 1, STEPS.length)
      return { ...state, step, maxReached: Math.max(state.maxReached, step) }
    }
    case 'RESUBMIT':
      return { ...state, step: 3, maxReached: 3, gate: undefined }
    case 'RESET':
      sessionStorage.removeItem('smart.sessionId')
      return { ...initial }
    default:
      return state
  }
}

// ---------- small shared pieces ----------

function Banner({ kind, children }: { kind: 'info' | 'success' | 'warning' | 'error'; children: React.ReactNode }) {
  return <div className={`banner banner-${kind}`}>{children}</div>
}

function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'CARD_NOT_FORWARDED')
      return 'No pending Smart session — read and forward the card on SmartLink, then retry.'
    if (err.code === 'BENEFIT_CHANGED') return `${err.message} (The benefit changed — go back and re-select.)`
    return err.message
  }
  return err instanceof Error ? err.message : String(err)
}

// Smart returns null for several numeric fields (unset amounts, etc.) — never trust a bare number.
const money = (n: number | null | undefined) =>
  (n ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })

// ---------- steps ----------

function StepActivate({ dispatch }: { state: State; dispatch: React.Dispatch<Action> }) {
  const [patientNumber, setPatientNumber] = useState('')
  const [visitNumber, setVisitNumber] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const activate = async () => {
    setBusy(true)
    setError('')
    try {
      const session = await api.activate(patientNumber.trim(), visitNumber.trim())
      sessionStorage.setItem('smart.sessionId', String(session.sessionId))
      dispatch({ type: 'PATCH', patch: { session } })
      dispatch({ type: 'ADVANCE' })
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card">
      <h2>1 · Activate the Smart session</h2>
      <p>
        The card must first be read and <strong>forwarded</strong> on SmartLink. Enter the patient number and the
        HMIS visit number — this fetches the pending session and binds the visit in one step.
      </p>
      <div className="form-grid">
        <label className="field">
          <span>Patient number / UHID *</span>
          <input value={patientNumber} onChange={(e) => setPatientNumber(e.target.value)} placeholder="e.g. TEST0611" />
        </label>
        <label className="field">
          <span>HMIS visit number *</span>
          <input value={visitNumber} onChange={(e) => setVisitNumber(e.target.value)} placeholder="e.g. OPV-4295-1" />
        </label>
      </div>
      {error && <Banner kind="error">{error}</Banner>}
      <div className="btn-row">
        <button className="btn btn-primary" disabled={busy || !patientNumber.trim() || !visitNumber.trim()} onClick={activate}>
          {busy ? 'Activating…' : 'Fetch & activate session'}
        </button>
      </div>
    </section>
  )
}

/** Benefits are identified by `id`; `spId` is the billing PC and repeats across benefits. */
const benefitKey = (b: Benefit) => (b.id !== null ? `id-${b.id}` : `pool-${b.poolNr}`)

function StepEligibility({ state, dispatch }: { state: State; dispatch: React.Dispatch<Action> }) {
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const sessionId = state.session!.sessionId

  // Always re-fetch member + benefits when this section mounts (GET /api/member
  // via smart-infra) — the spec wants fresh balances each time it is visited.
  useEffect(() => {
    let cancelled = false
    api
      .eligibility(sessionId)
      .then((eligibility) => {
        if (cancelled) return
        // Keep a previous selection only if that benefit still exists.
        const stillThere = state.benefit
          ? eligibility.benefits.find((b) => benefitKey(b) === benefitKey(state.benefit!))
          : undefined
        dispatch({ type: 'PATCH', patch: { eligibility, benefit: stillThere, copay: stillThere ? state.copay : undefined } })
      })
      .catch((err) => !cancelled && setError(errorText(err)))
      .finally(() => !cancelled && setBusy(false))
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId])

  const select = async (benefit: Benefit) => {
    dispatch({ type: 'PATCH', patch: { benefit, copay: undefined } })
    if (benefit.id !== null) {
      try {
        const copay = await api.copayment(sessionId, benefit.id)
        dispatch({ type: 'PATCH', patch: { copay } })
      } catch {
        // copay is informational — selection stands even if the rule fetch fails
      }
    }
  }

  const m = state.eligibility?.member
  return (
    <section className="card">
      <h2>2 · Member & benefit</h2>
      {busy && <p>Loading member details…</p>}
      {error && <Banner kind="error">{error}</Banner>}
      {m && (
        <>
          {m.vipMessage && <Banner kind="warning">VIP: {m.vipMessage}</Banner>}
          <dl className="kv">
            <div><dt>Member</dt><dd>{m.name}</dd></div>
            <div><dt>Member no.</dt><dd>{m.memberNumber}</dd></div>
            <div><dt>Scheme</dt><dd>{m.schemeName}</dd></div>
            <div><dt>Plan</dt><dd>{m.plan || '—'}</dd></div>
            <div><dt>Cover expiry</dt><dd>{m.coverExpiry || '—'}</dd></div>
            <div><dt>Session</dt><dd>{m.sessionType}</dd></div>
          </dl>
          <table className="table">
            <thead>
              <tr><th /><th>Benefit</th><th>Pool</th><th className="num">Available ({m.currency})</th><th>Status</th></tr>
            </thead>
            <tbody>
              {state.eligibility!.benefits.map((b) => {
                const selectable = b.claimable && b.billingStatus === 'Available'
                return (
                  <tr key={benefitKey(b)} className={selectable ? '' : 'muted'}>
                    <td>
                      <input
                        type="radio"
                        name="benefit"
                        disabled={!selectable}
                        checked={state.benefit ? benefitKey(state.benefit) === benefitKey(b) : false}
                        onChange={() => select(b)}
                      />
                    </td>
                    <td>{b.description}</td>
                    <td>{b.poolNr}</td>
                    <td className="num">{money(b.amount)}</td>
                    <td>{b.billingStatus}{!b.claimable && ' · not claimable'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {state.benefit && state.copay && (
            <Banner kind="info">
              Co-pay rule: {state.copay.type === 'PERCENTAGE' ? `${state.copay.amount ?? 0}% of the claim` : `fixed ${money(state.copay.amount)}`}
              {state.copay.is_copay_per_visit ? ' per visit' : ''} — applied by Smart, shown for the cashier's information.
            </Banner>
          )}
        </>
      )}
      <div className="btn-row">
        <button className="btn btn-primary" disabled={!state.benefit} onClick={() => dispatch({ type: 'ADVANCE' })}>
          Continue to billing
        </button>
      </div>
    </section>
  )
}

function StepBill({ state, dispatch }: { state: State; dispatch: React.Dispatch<Action> }) {
  const currency = state.eligibility?.member.currency ?? 'KES'
  const balance = state.benefit?.amount ?? 0
  const gross = state.lines.reduce((s, l) => s + l.quantity * l.unitPrice, 0)
  const cash = Math.max(0, gross - balance)
  const [loadingDraft, setLoadingDraft] = useState(
    !state.prefilled && Boolean(state.session),
  )
  const [draftError, setDraftError] = useState('')
  const prefillStarted = useRef(false)

  // Pre-fill the bill from the HMIS dashboard export for this ticket
  // (the ticket number is the visit number entered at activation).
  // Guarded by a ref, not just state: the effect fires twice under StrictMode,
  // and a late second response would clobber whatever the cashier has typed.
  useEffect(() => {
    if (state.prefilled || !state.session || prefillStarted.current) return
    prefillStarted.current = true
    api
      .claimDraft(state.session.sessionId)
      .then((draft) =>
        dispatch({
          type: 'PATCH',
          patch: {
            prefilled: true,
            invoiceNumber: draft.invoiceNumber || state.invoiceNumber,
            doctorName: draft.doctorName || state.doctorName,
            lines: draft.lines.length ? draft.lines : state.lines,
            diagnoses: draft.diagnoses.length ? draft.diagnoses : state.diagnoses,
          },
        }),
      )
      .catch((err) => {
        setDraftError(errorText(err))
        dispatch({ type: 'PATCH', patch: { prefilled: true } })
      })
      .finally(() => setLoadingDraft(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const setLine = (i: number, patch: Partial<DraftLine>) =>
    dispatch({ type: 'PATCH', patch: { lines: state.lines.map((l, x) => (x === i ? { ...l, ...patch } : l)) } })
  const setDx = (i: number, patch: Partial<DraftDiagnosis>) =>
    dispatch({ type: 'PATCH', patch: { diagnoses: state.diagnoses.map((d, x) => (x === i ? { ...d, ...patch } : d)) } })

  const linesOk = state.lines.length > 0 && state.lines.every((l) => l.itemCode.trim() && l.itemName.trim() && l.quantity > 0)
  const dxOk = state.diagnoses.length > 0 && state.diagnoses.filter((d) => d.isPrimary).length === 1
  const canContinue = linesOk && dxOk && state.invoiceNumber.trim() !== ''

  return (
    <section className="card">
      <h2>3 · Build the bill</h2>
      {loadingDraft && (
        <Banner kind="info">
          Loading the bill from the HMIS dashboard for ticket {state.session?.visitNumber}…
        </Banner>
      )}
      {draftError && (
        <Banner kind="warning">
          Could not pre-fill from the HMIS dashboard ({draftError}). Enter the bill manually.
        </Banner>
      )}
      <div className="form-grid">
        <label className="field">
          <span>HMIS invoice number *</span>
          <input
            value={state.invoiceNumber}
            onChange={(e) => dispatch({ type: 'PATCH', patch: { invoiceNumber: e.target.value } })}
            placeholder="e.g. INV27API.14.9"
          />
        </label>
        <label className="field">
          <span>Benefit (insurer pool) *</span>
          <select
            value={String(state.benefit?.id ?? state.benefit?.poolNr ?? '')}
            onChange={(e) => {
              const picked = (state.eligibility?.benefits ?? []).find(
                (b) => String(b.id ?? b.poolNr) === e.target.value,
              )
              if (picked) dispatch({ type: 'PATCH', patch: { benefit: picked } })
            }}
          >
            {(state.eligibility?.benefits ?? [])
              .filter((b) => b.claimable && b.billingStatus === 'Available')
              .map((b) => (
                <option key={String(b.id ?? b.poolNr)} value={String(b.id ?? b.poolNr)}>
                  {b.description} — {money(b.amount)} {currency}
                </option>
              ))}
          </select>
          <small className="hint">Change here if the insurer directs a different benefit.</small>
        </label>
        <label className="field">
          <span>Doctor name</span>
          <input value={state.doctorName} onChange={(e) => dispatch({ type: 'PATCH', patch: { doctorName: e.target.value } })} />
        </label>
      </div>

      <h3>Invoice lines</h3>
      <table className="table">
        <thead>
          <tr><th>Item code</th><th>Item name</th><th>Service group</th><th className="w-s">Qty</th><th className="w-m">Unit price</th><th className="w-m">Amount</th><th /></tr>
        </thead>
        <tbody>
          {state.lines.map((l, i) => (
            <tr key={i}>
              <td><input value={l.itemCode} onChange={(e) => setLine(i, { itemCode: e.target.value })} /></td>
              <td><input value={l.itemName} onChange={(e) => setLine(i, { itemName: e.target.value })} /></td>
              <td><input value={l.serviceGroup} onChange={(e) => setLine(i, { serviceGroup: e.target.value })} /></td>
              <td><input type="number" min={1} className="num" value={l.quantity} onChange={(e) => setLine(i, { quantity: Number(e.target.value) })} /></td>
              <td><input type="number" min={0} step="0.01" className="num" value={l.unitPrice} onChange={(e) => setLine(i, { unitPrice: Number(e.target.value) })} /></td>
              <td className="num">{money(l.quantity * l.unitPrice)}</td>
              <td><button className="btn btn-ghost" onClick={() => dispatch({ type: 'PATCH', patch: { lines: state.lines.filter((_, x) => x !== i) } })}>✕</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <button
        className="btn"
        onClick={() =>
          dispatch({
            type: 'PATCH',
            patch: { lines: [...state.lines, { itemCode: '', itemName: '', serviceGroup: '', quantity: 1, unitPrice: 0 }] },
          })
        }
      >
        + Add line
      </button>

      <h3>Diagnosis</h3>
      <table className="table">
        <thead>
          <tr><th>Code</th><th>Name</th><th>Standard</th><th className="w-s">Primary</th><th /></tr>
        </thead>
        <tbody>
          {state.diagnoses.map((d, i) => (
            <tr key={i}>
              <td><input value={d.code} placeholder="e.g. A01.3" onChange={(e) => setDx(i, { code: e.target.value })} /></td>
              <td><input value={d.name} onChange={(e) => setDx(i, { name: e.target.value })} /></td>
              <td><input value={d.codingStandard ?? 'ICD10'} onChange={(e) => setDx(i, { codingStandard: e.target.value })} /></td>
              <td className="center">
                <input
                  type="radio"
                  name="dx-primary"
                  checked={d.isPrimary}
                  onChange={() =>
                    dispatch({ type: 'PATCH', patch: { diagnoses: state.diagnoses.map((x, xi) => ({ ...x, isPrimary: xi === i })) } })
                  }
                />
              </td>
              <td><button className="btn btn-ghost" onClick={() => dispatch({ type: 'PATCH', patch: { diagnoses: state.diagnoses.filter((_, x) => x !== i) } })}>✕</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <button
        className="btn"
        onClick={() =>
          dispatch({
            type: 'PATCH',
            patch: {
              diagnoses: [...state.diagnoses, { code: '', name: '', codingStandard: 'ICD10', isPrimary: state.diagnoses.length === 0 }],
            },
          })
        }
      >
        + Add diagnosis
      </button>

      <div className="totals">
        <span>Gross: <strong>{money(gross)} {currency}</strong></span>
        <span>Benefit balance: <strong>{money(balance)} {currency}</strong></span>
        <span>
          Insurer pays: <strong>{money(gross - cash)} {currency}</strong>
          {cash > 0 && <> · patient pays cash: <strong className="warn">{money(cash)} {currency}</strong></>}
        </span>
      </div>
      {cash > 0 && (
        <Banner kind="warning">
          The bill exceeds the benefit balance. The excess of {money(cash)} {currency} will be submitted as a cash
          payment modifier (type 0) — collect it from the patient.
        </Banner>
      )}

      <div className="btn-row">
        <button className="btn btn-primary" disabled={!canContinue} onClick={() => dispatch({ type: 'ADVANCE' })}>
          Continue to submission
        </button>
      </div>
    </section>
  )
}

function StepSubmit({ state, dispatch }: { state: State; dispatch: React.Dispatch<Action> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [errorCode, setErrorCode] = useState('')

  const submit = async () => {
    setBusy(true)
    setError('')
    try {
      const draft: ClaimDraft = {
        invoiceNumber: state.invoiceNumber.trim(),
        benefitId: state.benefit!.id,
        benefitPoolNr: state.benefit!.poolNr,
        doctorName: state.doctorName || undefined,
        lines: state.lines,
        diagnoses: state.diagnoses,
      }
      await api.submitClaim(state.session!.sessionId, draft)
      dispatch({ type: 'ADVANCE' })
    } catch (err) {
      setError(errorText(err))
      setErrorCode(err instanceof ApiError ? err.code : '')
    } finally {
      setBusy(false)
    }
  }

  const currency = state.eligibility?.member.currency ?? 'KES'
  const gross = state.lines.reduce((s, l) => s + l.quantity * l.unitPrice, 0)
  return (
    <section className="card">
      <h2>4 · Submit the claim</h2>
      <p>
        On submit, smart-infra re-confirms the benefit, re-binds the visit number (both required by Smart), assembles
        the claim JSON and posts it. Amounts are recomputed server-side.
      </p>
      <dl className="kv">
        <div><dt>Invoice</dt><dd>{state.invoiceNumber}</dd></div>
        <div><dt>Visit</dt><dd>{state.session?.visitNumber}</dd></div>
        <div><dt>Benefit</dt><dd>{state.benefit?.description} (pool {state.benefit?.poolNr})</dd></div>
        <div><dt>Lines</dt><dd>{state.lines.length}</dd></div>
        <div><dt>Gross</dt><dd>{money(gross)} {currency}</dd></div>
      </dl>
      {error && (
        <Banner kind="error">
          {error}{' '}
          {errorCode === 'BENEFIT_CHANGED' && (
            <button className="btn btn-ghost" onClick={() => dispatch({ type: 'GO', step: 2 })}>Back to benefits</button>
          )}
        </Banner>
      )}
      <div className="btn-row">
        <button className="btn" onClick={() => dispatch({ type: 'GO', step: 3 })}>Back to bill</button>
        <button className="btn btn-primary" disabled={busy} onClick={submit}>
          {busy ? 'Posting…' : 'Post claim to Smart'}
        </button>
      </div>
    </section>
  )
}

function StepPrintGate({ state, dispatch }: { state: State; dispatch: React.Dispatch<Action> }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [polls, setPolls] = useState(0)
  const [showInvoice, setShowInvoice] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(null)
  const decision = state.gate?.decision

  const check = async () => {
    setBusy(true)
    setError('')
    try {
      const gate = await api.printGate(state.session!.sessionId, state.invoiceNumber.trim())
      dispatch({ type: 'PATCH', patch: { gate } })
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
      setPolls((p) => p + 1)
    }
  }

  useEffect(() => {
    const shouldCheck = polls === 0 || (decision === 'RETRIEVE_REQUIRED' && polls < 12)
    if (shouldCheck) timer.current = setTimeout(check, polls === 0 ? 0 : 10_000)
    return () => {
      if (timer.current) clearTimeout(timer.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decision, polls])

  return (
    <section className="card">
      <h2>5 · Print gate</h2>
      <p>The invoice may only print once the member has authenticated the claim on SmartLink (status <strong>Billed</strong>).</p>
      {error && <Banner kind="error">{error}</Banner>}
      {decision === 'RETRIEVE_REQUIRED' && (
        <Banner kind="warning">
          Claim is <strong>Pending</strong> — <em>Please Retrieve from Smart</em> on the SmartLink terminal.
          {polls < 12 ? ' Checking again automatically every 10 s.' : ' Auto-check stopped — use the button.'}
        </Banner>
      )}
      {decision === 'RESUBMIT_REQUIRED' && (
        <Banner kind="error">
          Claim was <strong>Cancelled</strong> on SmartLink — nothing was deducted. Resubmit the same bill;
          you can change the benefit first if the insurer directed a different one.
        </Banner>
      )}
      {decision === 'PRINT_ALLOWED' && (
        <Banner kind="success">
          Claim <strong>Billed</strong> — member authenticated. Print the invoice and close the session.
        </Banner>
      )}
      {state.gate && (
        <dl className="kv">
          <div><dt>Invoice</dt><dd>{state.gate.invoiceNumber}</dd></div>
          <div><dt>Payer</dt><dd>{state.gate.payerName || '—'}</dd></div>
          <div><dt>Scheme</dt><dd>{state.gate.schemeName || '—'}</dd></div>
        </dl>
      )}
      <div className="btn-row">
        <button className="btn" disabled={busy} onClick={check}>{busy ? 'Checking…' : 'Check status now'}</button>
        {decision === 'RESUBMIT_REQUIRED' && (
          <button className="btn btn-primary" onClick={() => dispatch({ type: 'RESUBMIT' })}>Resubmit claim</button>
        )}
        {decision === 'PRINT_ALLOWED' && (
          <>
            <button className="btn btn-success" onClick={() => window.print()}>Print invoice</button>
            <button className="btn" onClick={() => setShowInvoice((v) => !v)}>
              {showInvoice ? 'Hide preview' : 'Preview invoice'}
            </button>
            <button className="btn btn-primary" onClick={() => dispatch({ type: 'ADVANCE' })}>Continue to close</button>
          </>
        )}
      </div>

      <PrintableInvoice
        preview={showInvoice}
        invoiceNumber={state.invoiceNumber}
        payerName={state.gate?.payerName ?? ''}
        schemeName={state.eligibility?.member.schemeName ?? state.gate?.schemeName ?? ''}
        clientName={state.eligibility?.member.name ?? ''}
        memberNumber={state.eligibility?.member.memberNumber ?? ''}
        patientNumber={state.session?.patientNumber ?? ''}
        sessionType={state.session?.sessionType ?? 'Outpatient'}
        lines={state.lines}
        currency={state.eligibility?.member.currency ?? 'KES'}
      />
    </section>
  )
}

function StepClose({ state, dispatch }: { state: State; dispatch: React.Dispatch<Action> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [closed, setClosed] = useState(false)

  const close = async () => {
    setBusy(true)
    setError('')
    try {
      await api.close(state.session!.sessionId)
      setClosed(true)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card">
      <h2>6 · Close the session</h2>
      {closed ? (
        <>
          <Banner kind="success">Session closed. Billing for visit {state.session?.visitNumber} is complete.</Banner>
          <div className="btn-row">
            <button className="btn btn-primary" onClick={() => dispatch({ type: 'RESET' })}>New patient</button>
          </div>
        </>
      ) : (
        <>
          <p>End the Smart session so the card can be forwarded again for the next visit.</p>
          {error && <Banner kind="error">{error}</Banner>}
          <div className="btn-row">
            <button className="btn btn-primary" disabled={busy} onClick={close}>
              {busy ? 'Closing…' : 'Close session'}
            </button>
          </div>
        </>
      )}
    </section>
  )
}

// ---------- wizard shell ----------

export function Wizard() {
  const [state, dispatch] = useReducer(reducer, initial)

  // Resume an in-flight session after a page refresh.
  useEffect(() => {
    const stored = sessionStorage.getItem('smart.sessionId')
    if (!stored) return
    api
      .getSession(Number(stored))
      .then((session) => {
        if (session.status === 'ACTIVE') {
          dispatch({ type: 'PATCH', patch: { session, step: 2, maxReached: 2 } })
        } else {
          sessionStorage.removeItem('smart.sessionId')
        }
      })
      .catch(() => sessionStorage.removeItem('smart.sessionId'))
  }, [])

  const steps = [StepActivate, StepEligibility, StepBill, StepSubmit, StepPrintGate, StepClose]
  const Step = steps[state.step - 1]

  return (
    <div>
      <ol className="stepper">
        {STEPS.map((label, i) => {
          const n = i + 1
          const cls = n === state.step ? 'current' : n < state.step ? 'done' : 'todo'
          return (
            <li key={label} className={cls}>
              <button disabled={n > state.maxReached || n === state.step} onClick={() => dispatch({ type: 'GO', step: n })}>
                <i>{cls === 'done' ? '✓' : n}</i> {label}
              </button>
            </li>
          )
        })}
      </ol>
      <Step key={state.step} state={state} dispatch={dispatch} />
    </div>
  )
}
