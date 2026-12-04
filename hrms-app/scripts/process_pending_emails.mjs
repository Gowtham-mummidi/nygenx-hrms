import { loadLocalEnv, sendEmailViaSmtp } from './smtp-client.mjs'

loadLocalEnv()

const SUPABASE_URL = process.env.VITE_SUPABASE_URL || 'https://wmcayyxmdluvpuwadphv.supabase.co'
const SUPABASE_KEY = process.env.VITE_SUPABASE_ANON_KEY || 'sb_publishable_NCXKqnblLnS-BZ9KOT5K-w_A0IsrMw1'

export function sendEmailViaTls({ to, subject, html }) {
  return sendEmailViaSmtp({ to, subject, html })
}

async function run() {
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/audit_logs?action=eq.EMAIL_PENDING&select=id,details,created_at&order=created_at.asc`, {
      headers: {
        'apikey': SUPABASE_KEY,
        'Authorization': `Bearer ${SUPABASE_KEY}`,
      }
    })
    const list = await res.json()
    console.log(`Found ${list.length} pending emails in audit_logs`)

    for (const item of list) {
      const { to, subject, html, refId } = item.details || {}
      if (!to || !subject || !html) continue
      try {
        console.log(`Dispatching pending email -> ${to} (Ref: ${refId || 'N/A'})...`)
        await sendEmailViaTls({ to, subject, html })
        await fetch(`${SUPABASE_URL}/rest/v1/audit_logs?id=eq.${item.id}`, {
          method: 'PATCH',
          headers: {
            'apikey': SUPABASE_KEY,
            'Authorization': `Bearer ${SUPABASE_KEY}`,
            'Content-Type': 'application/json',
            'Prefer': 'return=minimal'
          },
          body: JSON.stringify({ action: 'EMAIL_SENT' })
        })
        console.log(`Updated audit_log status to EMAIL_SENT for id: ${item.id}`)
      } catch (err) {
        console.error(`Failed to send to ${to}:`, err.message)
      }
    }
    console.log('Finished processing all pending emails.')
  } catch (err) {
    console.error('Fatal runner error:', err.message)
  }
}

run()
