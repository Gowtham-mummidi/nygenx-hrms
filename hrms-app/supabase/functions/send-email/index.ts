// Supabase Edge Function: send-email
// Serves transactional emails via Resend SMTP (smtp.resend.com:465 SSL)

import { serve } from "https://deno.land/std@0.177.0/http/server.ts"

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const SMTP_HOST = Deno.env.get('SMTP_HOST') || 'smtp.resend.com'
const SMTP_PORT = parseInt(Deno.env.get('SMTP_PORT') || '465')
const SMTP_USER = Deno.env.get('SMTP_USER') || 'resend'
const SMTP_PASS = Deno.env.get('SMTP_PASS') || ''
const SMTP_FROM = Deno.env.get('SMTP_FROM') || 'onboarding@resend.dev'

async function sendSmtpEmail({ to, subject, html, fromName = 'NYGENX Human Resources', replyTo }: { to: string; subject: string; html: string; fromName?: string; replyTo?: string }) {
  if (!SMTP_PASS) {
    throw new Error('SMTP_PASS secret is not configured in Supabase Edge Function secrets')
  }

  const conn = await Deno.connectTls({
    hostname: SMTP_HOST,
    port: SMTP_PORT,
  })

  const encoder = new TextEncoder()
  const decoder = new TextDecoder()

  async function readResponse(): Promise<string> {
    let full = ''
    while (true) {
      const buf = new Uint8Array(4096)
      const n = await conn.read(buf)
      if (n === null) break
      full += decoder.decode(buf.subarray(0, n))
      const lines = full.split(/\r?\n/).filter((l) => l.length > 0)
      const lastLine = lines[lines.length - 1] || ''
      if (full.endsWith('\n') && /^\d{3}(?: |$)/.test(lastLine)) {
        break
      }
    }
    return full
  }

  async function sendCommand(cmd: string): Promise<string> {
    await conn.write(encoder.encode(cmd + '\r\n'))
    return await readResponse()
  }

  try {
    // 1. Initial greeting
    await readResponse()

    // 2. EHLO
    await sendCommand('EHLO localhost')

    // 3. AUTH LOGIN
    await sendCommand('AUTH LOGIN')
    await sendCommand(btoa(SMTP_USER))
    const authRes = await sendCommand(btoa(SMTP_PASS))
    if (!authRes.startsWith('235')) {
      throw new Error('SMTP Authentication Failed: ' + authRes.trim())
    }

    // 4. MAIL FROM & RCPT TO
    const mailFromRes = await sendCommand(`MAIL FROM:<${SMTP_FROM}>`)
    if (!mailFromRes.startsWith('250')) {
      throw new Error('Sender rejected: ' + mailFromRes.trim())
    }
    const rcptRes = await sendCommand(`RCPT TO:<${to}>`)
    if (!rcptRes.startsWith('250')) {
      throw new Error('Recipient rejected: ' + rcptRes.trim())
    }

    // 5. DATA
    const dataPrompt = await sendCommand('DATA')
    if (!dataPrompt.startsWith('354')) {
      throw new Error('DATA command rejected: ' + dataPrompt.trim())
    }

    const message = [
      `From: "${fromName}" <${SMTP_FROM}>`,
      `To: <${to}>`,
      ...(replyTo ? [`Reply-To: <${replyTo.replace(/[\r\n<>]/g, '')}>`] : []),
      `Subject: ${subject}`,
      `MIME-Version: 1.0`,
      `Content-Type: text/html; charset=utf-8`,
      ``,
      html,
      `\r\n.`
    ].join('\r\n')

    const dataRes = await sendCommand(message)
    await sendCommand('QUIT')

    if (!dataRes.startsWith('250')) {
      throw new Error('Failed to deliver message data: ' + dataRes.trim())
    }

    return { success: true, response: dataRes.trim() }
  } finally {
    try {
      conn.close()
    } catch {}
  }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const { to, subject, html, fromName, replyTo } = await req.json()

    if (!to || !subject || !html) {
      return new Response(JSON.stringify({ error: 'Missing required parameters (to, subject, html)' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const result = await sendSmtpEmail({ to, subject, html, fromName, replyTo })

    return new Response(JSON.stringify({ success: true, result }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  } catch (error: any) {
    return new Response(JSON.stringify({ error: error.message || 'Internal error' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})
