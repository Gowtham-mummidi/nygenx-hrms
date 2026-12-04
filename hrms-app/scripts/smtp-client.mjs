import fs from 'fs'
import path from 'path'
import tls from 'tls'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ENV_PATH = path.resolve(__dirname, '../.env')

export function loadLocalEnv() {
  if (!fs.existsSync(ENV_PATH)) return
  const lines = fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/)
  for (const raw of lines) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eqIdx = line.indexOf('=')
    if (eqIdx === -1) continue
    const key = line.slice(0, eqIdx).trim()
    let val = line.slice(eqIdx + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = val
    }
  }
}

export function getSmtpConfig() {
  loadLocalEnv()
  return {
    host: process.env.SMTP_HOST || 'smtp.resend.com',
    port: parseInt(process.env.SMTP_PORT || '465', 10),
    user: process.env.SMTP_USER || 'resend',
    pass: process.env.SMTP_PASS || '',
    from: process.env.SMTP_FROM || 'onboarding@resend.dev',
    fromName: process.env.SMTP_FROM_NAME || 'NYGENX Human Resources',
  }
}

export function sendEmailViaSmtp({ to, subject, html, fromName }) {
  const config = getSmtpConfig()
  if (!config.pass) {
    return Promise.reject(new Error('SMTP_PASS is not set in environment or hrms-app/.env'))
  }
  const senderName = fromName || config.fromName

  return new Promise((resolve, reject) => {
    const socket = tls.connect(config.port, config.host, { rejectUnauthorized: false }, () => {
      console.log(`[SMTP] Connected to ${config.host}:${config.port} for ${to}`)
    })

    let step = 0
    let buffer = ''
    let settled = false
    socket.setEncoding('utf8')

    const finish = (err, result) => {
      if (settled) return
      settled = true
      if (err) {
        socket.destroy()
        reject(err)
      } else {
        socket.end()
        resolve(result)
      }
    }

    socket.on('data', (data) => {
      buffer += data
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() || ''

      for (const line of lines) {
        if (!line) continue
        // Wait for final line of multi-line SMTP responses (e.g., 250-... followed by 250 ...)
        if (/^\d{3}-/.test(line)) continue

        if (line.startsWith('220') && step === 0) {
          step = 1
          socket.write('EHLO localhost\r\n')
        } else if (line.startsWith('250') && step === 1) {
          step = 2
          socket.write('AUTH LOGIN\r\n')
        } else if (line.startsWith('334') && step === 2) {
          step = 3
          socket.write(Buffer.from(config.user).toString('base64') + '\r\n')
        } else if (line.startsWith('334') && step === 3) {
          step = 4
          socket.write(Buffer.from(config.pass).toString('base64') + '\r\n')
        } else if (line.startsWith('235') && step === 4) {
          step = 5
          socket.write(`MAIL FROM:<${config.from}>\r\n`)
        } else if (line.startsWith('250') && step === 5) {
          step = 6
          socket.write(`RCPT TO:<${to}>\r\n`)
        } else if (line.startsWith('250') && step === 6) {
          step = 7
          socket.write('DATA\r\n')
        } else if (line.startsWith('354') && step === 7) {
          step = 8
          const message = [
            `From: "${senderName}" <${config.from}>`,
            `To: <${to}>`,
            `Subject: ${subject}`,
            `MIME-Version: 1.0`,
            `Content-Type: text/html; charset=utf-8`,
            ``,
            html,
            `\r\n.\r\n`,
          ].join('\r\n')
          socket.write(message)
        } else if (line.startsWith('250') && step === 8) {
          step = 9
          socket.write('QUIT\r\n')
        } else if (line.startsWith('221') && step === 9) {
          finish(null, { success: true })
        } else if (line.startsWith('5') || line.startsWith('4')) {
          finish(new Error('SMTP Error: ' + line.trim()))
        }
      }
    })

    socket.on('error', (err) => finish(err))
    socket.setTimeout(25000, () => finish(new Error('SMTP timeout')))
  })
}

