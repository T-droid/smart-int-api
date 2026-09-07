import './invoice.css'
import type { DraftLine } from './api'

/**
 * CheckUps insurance invoice, per the approved print design.
 *
 * Everything in PLACEHOLDER is not yet available from Smart or the HMIS
 * dashboard export — swap these for real values when the sources exist.
 * Retail pricing (and therefore the savings figures) is the big one: the
 * dashboard export carries only the charged unit price.
 */
const PLACEHOLDER = {
  card: 'SLADE',
  nextRefillDate: '—',
  tax: 0,
  less: 0,
  servedBy: '—',
  mpesaPaybill: '4109427',
  buyGoodsTill: '5203641',
  /** Retail unit price per item code, once the HMIS exposes it. */
  retailByItemCode: {} as Record<string, number>,
}

export interface InvoiceProps {
  invoiceNumber: string
  payerName: string
  schemeName: string
  clientName: string
  memberNumber: string
  patientNumber: string
  sessionType: string
  lines: DraftLine[]
  currency: string
  /** Screen preview (outside of printing). */
  preview?: boolean
}

const money = (n: number) =>
  n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })

const shortDate = (d: Date) =>
  `${String(d.getDate()).padStart(2, '0')}-${d.toLocaleString('en', { month: 'short' })}-${d.getFullYear()}`

export function PrintableInvoice({
  invoiceNumber,
  payerName,
  schemeName,
  clientName,
  memberNumber,
  patientNumber,
  sessionType,
  lines,
  currency,
  preview,
}: InvoiceProps) {
  const rows = lines.map((l) => {
    const total = l.quantity * l.unitPrice
    const retailUnit = PLACEHOLDER.retailByItemCode[l.itemCode]
    const retail = retailUnit ? retailUnit * l.quantity : undefined
    return { ...l, total, retail, saved: retail ? retail - total : undefined }
  })

  const totalBill = rows.reduce((s, r) => s + r.total, 0)
  const retailTotal = rows.reduce((s, r) => s + (r.retail ?? r.total), 0)
  const savings = retailTotal - totalBill
  const savingsPct = retailTotal > 0 ? (savings / retailTotal) * 100 : 0
  const hasRetail = rows.some((r) => r.retail !== undefined)
  const balance = totalBill + PLACEHOLDER.tax - PLACEHOLDER.less
  const ipOpd = sessionType.toLowerCase().startsWith('in') ? 'IP' : 'OPD'

  return (
    <div className={`printable invoice${preview ? ' invoice-preview' : ''}`}>
      <header className="inv-head">
        <div className="inv-brand">
          <div className="inv-logo" aria-hidden>
            ✚
          </div>
          <div>
            <div className="inv-wordmark">CHECKUPS</div>
            <div className="inv-centre">CheckUps Medical Centre</div>
            <div className="inv-tagline">"Where time matters..."</div>
          </div>
        </div>
        <div className="inv-contact">
          <div>
            <strong>P.O. Box 38127-00100</strong>
          </div>
          <div>
            <strong>Nairobi, Kenya</strong>
          </div>
          <div>Tel: 0111 050 290</div>
          <div>Email: customercare@checkupsmed.com</div>
          <div className="inv-web">www.checkupsmed.com</div>
        </div>
      </header>

      <div className="inv-title-row">
        <div>
          <div className="inv-eyebrow">CheckUps Cova · Care Wallet</div>
          <h1>Insurance Invoice</h1>
        </div>
        <div className="inv-number">
          <div className="inv-eyebrow">Invoice No.</div>
          <div className="inv-number-value">{invoiceNumber || '—'}</div>
        </div>
      </div>

      <div className="inv-scheme">
        <div>
          <span className="inv-label">Insurance:</span> <strong>{payerName || '—'}</strong>
        </div>
        <div>
          <span className="inv-label">Card:</span> <strong>{PLACEHOLDER.card}</strong>
        </div>
        <div>
          <span className="inv-label">Scheme:</span> <strong>{schemeName || '—'}</strong>
        </div>
      </div>

      <div className="inv-meta">
        <div>
          <span className="inv-label">Client Name:</span> <strong>{clientName || '—'}</strong>
        </div>
        <div>
          <span className="inv-label">Date:</span> <strong>{shortDate(new Date())}</strong>
        </div>
        <div>
          <span className="inv-label">Member No:</span> <strong>{memberNumber || '—'}</strong>
        </div>
        <div>
          <span className="inv-label">Patient No:</span> <strong>{patientNumber || '—'}</strong>
        </div>
        <div>
          <span className="inv-label">IP / OPD:</span> <strong>{ipOpd}</strong>
        </div>
        <div>
          <span className="inv-label">Next refill date:</span>{' '}
          <strong className="inv-amber">{PLACEHOLDER.nextRefillDate}</strong>
        </div>
      </div>

      {hasRetail && (
        <div className="inv-savings-banner">
          <div>
            <div className="inv-eyebrow inv-eyebrow-light">Your CheckUps savings on this order</div>
            <div className="inv-savings-copy">
              You paid the CheckUps price instead of retail on every item below.
            </div>
          </div>
          <div className="inv-savings-figure">
            <div className="inv-savings-amount">
              {currency} {savings.toLocaleString(undefined, { maximumFractionDigits: 0 })}
            </div>
            <div className="inv-savings-pct">{savingsPct.toFixed(1)}% off retail</div>
          </div>
        </div>
      )}

      <table className="inv-items">
        <thead>
          <tr>
            <th>Item &amp; description</th>
            <th className="num">Qty</th>
            <th className="num">Unit price</th>
            <th className="num">Retail value</th>
            <th className="num">CheckUps total</th>
            <th className="num">You save</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              <td className="inv-item-name">{r.itemName || r.itemCode}</td>
              <td className="num">{r.quantity}</td>
              <td className="num">{money(r.unitPrice)}</td>
              <td className="num inv-struck">{r.retail !== undefined ? money(r.retail) : '—'}</td>
              <td className="num inv-strong">{money(r.total)}</td>
              <td className="num inv-green">{r.saved !== undefined ? money(r.saved) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="inv-foot">
        <div className="inv-wallet">
          <div className="inv-eyebrow">Top up your Cova wallet</div>
          <div>
            M-PESA Paybill: <strong>{PLACEHOLDER.mpesaPaybill}</strong>
          </div>
          <div>
            Account No: <strong>{memberNumber || '—'}</strong>{' '}
            <span className="inv-muted">(your Member No)</span>
          </div>
          <div>
            Or Buy Goods Till: <strong>{PLACEHOLDER.buyGoodsTill}</strong>
          </div>
          <p className="inv-wallet-copy">
            Load your wallet, unlock 4× the value in care. Health insurance excludes. CheckUps
            includes.
          </p>
        </div>

        <div className="inv-totals">
          <div className="inv-total-row">
            <span>Retail value</span>
            <span className="inv-struck">
              {hasRetail ? `Ksh ${money(retailTotal)}` : '—'}
            </span>
          </div>
          <div className="inv-total-row">
            <span>Total bill (CheckUps)</span>
            <strong>Ksh {money(totalBill)}</strong>
          </div>
          <div className="inv-total-row">
            <span>Tax</span>
            <span>Ksh {money(PLACEHOLDER.tax)}</span>
          </div>
          <div className="inv-total-row">
            <span>Less</span>
            <span>Ksh {money(PLACEHOLDER.less)}</span>
          </div>
          <div className="inv-total-row inv-balance">
            <span>Invoice balance</span>
            <strong>Ksh {money(balance)}</strong>
          </div>
          {hasRetail && (
            <div className="inv-total-savings">
              <span>Total savings</span>
              <strong>
                Ksh {savings.toLocaleString(undefined, { maximumFractionDigits: 0 })} ·{' '}
                {savingsPct.toFixed(1)}%
              </strong>
            </div>
          )}
        </div>
      </div>

      <div className="inv-signoff">
        <div className="inv-sign-line">
          <span>Customer signature:</span>
          <i />
        </div>
        <div className="inv-sign-line">
          <span>Sign date:</span>
          <i />
        </div>
        <div className="inv-sign-line">
          <span>Refill date:</span>
          <i />
        </div>
      </div>
      <div className="inv-signoff">
        <div className="inv-sign-line inv-cardrun">
          <span>
            Smart Card run: Yes <b /> No <b />
          </span>
        </div>
        <div className="inv-sign-line inv-served">
          <span>Printed &amp; served by:</span>
          <i>
            <strong>{PLACEHOLDER.servedBy}</strong>
          </i>
        </div>
      </div>

      <footer className="inv-terms">
        <p className="inv-consent">
          Upon signing this invoice you confirm the medicines received are as per the
          prescription/order and are in good condition.
        </p>
        <p className="inv-consent-check">
          <b /> I consent to be contacted for refills.
        </p>
        <p className="inv-thanks">
          Thank you for choosing CheckUps — where your family is always covered.
        </p>
      </footer>
    </div>
  )
}
