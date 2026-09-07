import { useEffect, useState } from 'react'
import './App.css'
import { api } from './api'
import { Wizard } from './wizard'

export default function App() {
  const [backend, setBackend] = useState<'checking' | 'up' | 'down'>('checking')
  const [country, setCountry] = useState('')

  useEffect(() => {
    api
      .features()
      .then((f) => {
        setBackend('up')
        setCountry(f.country)
      })
      .catch(() => setBackend('down'))
  }, [])

  return (
    <>
      <header className="app-header">
        <h1>Smart ↔ HMIS Billing</h1>
        <span className="subtitle">outpatient · via smart-infra</span>
        <span className={`pill pill-${backend}`}>
          {backend === 'up' ? `connected · ${country}` : backend === 'down' ? 'backend unreachable' : 'connecting…'}
        </span>
      </header>
      <main className="app-main">
        {backend === 'down' ? (
          <div className="banner banner-error">
            Cannot reach smart-infra. Start it with <code>pnpm start:dev</code> in <code>smart-infra/</code> and reload.
          </div>
        ) : (
          <Wizard />
        )}
      </main>
    </>
  )
}
