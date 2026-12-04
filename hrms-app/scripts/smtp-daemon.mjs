/**
 * HRMS NYGENX — Background SMTP Mailer Daemon
 * Polls audit_logs for EMAIL_PENDING records and delivers them via TLS SMTP.
 * After successful delivery, updates the row to EMAIL_SENT to prevent re-delivery.
 */

import { createClient } from '@supabase/supabase-js'
import { getSmtpConfig, loadLocalEnv, sendEmailViaSmtp } from './smtp-client.mjs'

loadLocalEnv()

const SUPABASE_URL = process.env.VITE_SUPABASE_URL || 'https://wmcayyxmdluvpuwadphv.supabase.co'
const SUPABASE_KEY = process.env.VITE_SUPABASE_ANON_KEY || 'sb_publishable_NCXKqnblLnS-BZ9KOT5K-w_A0IsrMw1'

const SMTP_CONFIG = getSmtpConfig()

const POLL_INTERVAL_MS = 15000
const MAX_RETRIES = 3

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY)

async function processPendingEmails() {
  const { data: pending, error } = await supabase
    .from('audit_logs')
    .select('id, details')
    .eq('action', 'EMAIL_PENDING')
    .order('created_at', { ascending: true })
    .limit(10)

  if (error) { console.error('[MAILER] Fetch error:', error.message); return }
  if (!pending || pending.length === 0) return

  for (const log of pending) {
    const details = log.details || {}
    const { to, subject, html, refId } = details

    if (!to || !subject || !html) {
      console.warn(`[MAILER] Skipping log ${log.id} — missing fields`)
      await supabase.from('audit_logs').update({ action: 'EMAIL_FAILED', details: { ...details, last_error: 'Missing required fields' } }).eq('id', log.id)
      continue
    }

    if ((details.retry_count || 0) >= MAX_RETRIES) {
      await supabase.from('audit_logs').update({ action: 'EMAIL_FAILED' }).eq('id', log.id)
      continue
    }

    // *** CRITICAL: Mark as IN_PROGRESS before sending to prevent concurrent re-delivery ***
    await supabase.from('audit_logs').update({ action: 'EMAIL_IN_PROGRESS' }).eq('id', log.id)

    console.log(`[MAILER] Dispatching email to: ${to} (Ref: ${refId || 'N/A'})...`)
    try {
      await sendEmailViaSmtp({ to, subject, html })
      await supabase.from('audit_logs').update({
        action: 'EMAIL_SENT',
        details: { ...details, delivered_at: new Date().toISOString() },
      }).eq('id', log.id)
      console.log(`✅ Email delivered to ${to}`)
    } catch (err) {
      const retries = (details.retry_count || 0) + 1
      console.error(`❌ Failed to deliver to ${to}:`, err.message)
      await supabase.from('audit_logs').update({
        action: retries >= MAX_RETRIES ? 'EMAIL_FAILED' : 'EMAIL_PENDING',
        details: { ...details, retry_count: retries, last_error: err.message, last_attempt_at: new Date().toISOString() },
      }).eq('id', log.id)
    }
  }
}

async function main() {
  console.log('[MAILER] NYGENX SMTP Daemon started')
  console.log(`[MAILER] SMTP: ${SMTP_CONFIG.user}@${SMTP_CONFIG.host}:${SMTP_CONFIG.port} (from: ${SMTP_CONFIG.from})`)
  console.log(`[MAILER] Poll interval: ${POLL_INTERVAL_MS / 1000}s | Max retries: ${MAX_RETRIES}`)
  await processPendingEmails()
  setInterval(processPendingEmails, POLL_INTERVAL_MS)
}

main().catch((err) => { console.error('[MAILER] Fatal error:', err); process.exit(1) })



