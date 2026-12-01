import { createTransport } from 'nodemailer'
import { CODE_TTL } from '../shared/rules.ts'

export type Mailer = {
  sendCode(to: string, code: string): Promise<void>
}

/** For local development: the code shows up in the terminal instead of an inbox. */
export function consoleMailer(): Mailer {
  return {
    async sendCode(to, code) {
      console.log(`\n  Sign-in code for ${to}: ${code}\n`)
    },
  }
}

export function smtpMailer(url: string, from: string): Mailer {
  const transport = createTransport(url)
  const minutes = Math.round(CODE_TTL / 60_000)
  return {
    async sendCode(to, code) {
      await transport.sendMail({
        from,
        to,
        subject: `${code} is your SwipeShare code`,
        text: [
          `Your SwipeShare sign-in code is ${code}.`,
          '',
          `It works once and expires in ${minutes} minutes.`,
          'If you didn’t ask for it, you can ignore this email.',
        ].join('\n'),
      })
    },
  }
}
