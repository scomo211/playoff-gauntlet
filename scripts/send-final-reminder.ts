/**
 * Send final contract length reminder to specific owners
 * Run with: RESEND_API_KEY=xxx npx tsx scripts/send-final-reminder.ts
 */

import { Resend } from 'resend'

const DEADLINE = 'Friday, November 7th at 8:00 PM Eastern'

const OWNERS_TO_NOTIFY = [
  { name: 'Brad Wandell', email: 'wandell.brad@gmail.com', players: 12 },
  { name: 'Ryan Hossick', email: 'rhossick@gmail.com', players: 15 },
]

function generateFinalReminderEmail(firstName: string, playerCount: number): string {
  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #0f172a; margin: 0; padding: 40px 20px;">
  <div style="max-width: 600px; margin: 0 auto; background-color: #1e293b; border-radius: 12px; overflow: hidden;">
    <div style="background: linear-gradient(135deg, #f59e0b 0%, #d97706 100%); padding: 32px; text-align: center;">
      <h1 style="color: white; margin: 0; font-size: 24px;">Final Reminder: Contract Lengths</h1>
      <p style="color: #fef3c7; margin: 8px 0 0 0; font-size: 14px;">Action Required Before Tomorrow Night</p>
    </div>

    <div style="padding: 32px;">
      <p style="color: #e2e8f0; font-size: 16px; line-height: 1.6; margin: 0 0 24px 0;">
        Hey ${firstName},
      </p>

      <p style="color: #e2e8f0; font-size: 16px; line-height: 1.6; margin: 0 0 24px 0;">
        Quick reminder — you still need to set contract lengths for your <strong>${playerCount} players</strong> from the 2026 auction.
      </p>

      <div style="background-color: #fef3c7; border: 2px solid #f59e0b; border-radius: 8px; padding: 20px; margin: 24px 0;">
        <p style="color: #92400e; font-weight: 600; margin: 0 0 8px 0; font-size: 18px;">New Deadline: ${DEADLINE}</p>
        <p style="color: #78350f; margin: 0; font-size: 14px; line-height: 1.6;">
          After this deadline, all your drafted players will default to <strong>1-year contracts</strong> and we'll move forward with the season.
        </p>
      </div>

      <div style="background-color: #0f172a; border-radius: 8px; padding: 20px; margin: 24px 0;">
        <p style="color: #fbbf24; font-weight: 600; margin: 0 0 12px 0;">Quick steps:</p>
        <ol style="color: #e2e8f0; margin: 0; padding-left: 20px; line-height: 1.8;">
          <li>Log in to <strong>playoffgauntlet.com</strong></li>
          <li>Go to "My Team"</li>
          <li>Click the dots on blue-highlighted players to set years</li>
          <li>Hit <strong>"Save Contract Lengths"</strong></li>
        </ol>
      </div>

      <div style="text-align: center; margin: 32px 0;">
        <a href="https://playoffgauntlet.com/salarycap/my-team"
           style="display: inline-block; background-color: #f59e0b; color: #1e293b; text-decoration: none; padding: 14px 28px; border-radius: 8px; font-weight: 600; font-size: 16px;">
          Set Contract Lengths Now
        </a>
      </div>

      <p style="color: #94a3b8; font-size: 14px; line-height: 1.6; margin: 24px 0 0 0; text-align: center;">
        Thanks!
      </p>
    </div>

    <div style="background-color: #0f172a; padding: 24px; text-align: center;">
      <p style="color: #64748b; font-size: 12px; margin: 0;">
        You're receiving this because you're a member of the Salary Cap league.<br>
        <a href="https://playoffgauntlet.com" style="color: #64748b;">playoffgauntlet.com</a>
      </p>
    </div>
  </div>
</body>
</html>
`
}

async function sendReminders() {
  const RESEND_API_KEY = process.env.RESEND_API_KEY
  if (!RESEND_API_KEY) {
    console.error('ERROR: RESEND_API_KEY not found')
    process.exit(1)
  }

  const resend = new Resend(RESEND_API_KEY)

  console.log('SENDING FINAL REMINDER')
  console.log('======================')
  console.log(`Deadline: ${DEADLINE}`)
  console.log('')

  for (const owner of OWNERS_TO_NOTIFY) {
    const firstName = owner.name.split(' ')[0]

    try {
      await resend.emails.send({
        from: 'Playoff Gauntlet <reminders@playoffgauntlet.com>',
        to: owner.email,
        subject: `Final Reminder: Contract Lengths Due ${DEADLINE}`,
        html: generateFinalReminderEmail(firstName, owner.players)
      })

      console.log(`SENT: ${owner.name} <${owner.email}>`)
    } catch (err) {
      console.error(`ERROR: ${owner.name} - ${err instanceof Error ? err.message : 'Unknown error'}`)
    }
  }

  console.log('')
  console.log('Done!')
}

sendReminders()
