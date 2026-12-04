import type { VercelRequest, VercelResponse } from '@vercel/node'
import { Resend } from 'resend'
import { createClient } from '@supabase/supabase-js'

const RESEND_API_KEY = process.env.RESEND_API_KEY
const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

// Deadline: Thursday, November 6, 2026 at 8:00 PM ET
const DEADLINE = 'Thursday, November 6th at 8:00 PM Eastern'

function generateReminderEmail(firstName: string, playerCount: number): string {
  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #0f172a; margin: 0; padding: 40px 20px;">
  <div style="max-width: 600px; margin: 0 auto; background-color: #1e293b; border-radius: 12px; overflow: hidden;">
    <div style="background: linear-gradient(135deg, #0ea5e9 0%, #0284c7 100%); padding: 32px; text-align: center;">
      <h1 style="color: white; margin: 0; font-size: 24px;">Contract Lengths Needed</h1>
      <p style="color: #bae6fd; margin: 8px 0 0 0; font-size: 14px;">Salary Cap League Action Required</p>
    </div>

    <div style="padding: 32px;">
      <p style="color: #e2e8f0; font-size: 16px; line-height: 1.6; margin: 0 0 24px 0;">
        Hey ${firstName},
      </p>

      <p style="color: #e2e8f0; font-size: 16px; line-height: 1.6; margin: 0 0 24px 0;">
        We're re-opening the window for setting contract lengths on your newly drafted players. You have <strong>${playerCount} players</strong> from the 2026 auction that need contract lengths assigned.
      </p>

      <div style="background-color: #fef3c7; border: 1px solid #fcd34d; border-radius: 8px; padding: 20px; margin: 24px 0;">
        <p style="color: #92400e; font-weight: 600; margin: 0 0 8px 0;">Deadline: ${DEADLINE}</p>
        <p style="color: #78350f; margin: 0; font-size: 14px; line-height: 1.6;">
          If you don't set contract lengths by the deadline, all your drafted players will default to <strong>1-year contracts</strong>.
        </p>
      </div>

      <div style="background-color: #0f172a; border-radius: 8px; padding: 20px; margin: 24px 0;">
        <p style="color: #7dd3fc; font-weight: 600; margin: 0 0 12px 0;">How to set contract lengths:</p>
        <ol style="color: #e2e8f0; margin: 0; padding-left: 20px; line-height: 1.8;">
          <li>Log in to Playoff Gauntlet</li>
          <li>Go to your "My Team" page</li>
          <li>Find your newly drafted players (highlighted in blue)</li>
          <li>Click the dots next to each player to set 1-3 years (5 for rookies)</li>
          <li><strong>Click "Save Contract Lengths"</strong> at the bottom</li>
        </ol>
      </div>

      <div style="text-align: center; margin: 32px 0;">
        <a href="https://playoffgauntlet.com/salarycap/my-team"
           style="display: inline-block; background-color: #0ea5e9; color: white; text-decoration: none; padding: 14px 28px; border-radius: 8px; font-weight: 600; font-size: 16px;">
          Set Contract Lengths Now
        </a>
      </div>

      <p style="color: #94a3b8; font-size: 14px; line-height: 1.6; margin: 24px 0 0 0; text-align: center;">
        Thanks for taking care of this!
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

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Verify authorization
  const authHeader = req.headers.authorization
  const apiKey = req.query.key || req.headers['x-api-key']
  const isAuthorized =
    authHeader === `Bearer ${process.env.CRON_SECRET}` ||
    apiKey === process.env.CRON_SECRET

  if (!isAuthorized) {
    return res.status(401).json({ error: 'Unauthorized' })
  }

  if (!RESEND_API_KEY) {
    return res.status(500).json({ error: 'Missing RESEND_API_KEY' })
  }

  const resend = new Resend(RESEND_API_KEY)
  const dryRun = req.query.dry === 'true'
  const testEmail = req.query.email as string | undefined

  // Get all owners
  const { data: owners } = await supabase
    .from('salarycap_owners')
    .select('id, owner_name, email')

  // Get contracts that have NEVER been modified (created_at === updated_at)
  // for auction players from 2026
  const { data: contracts } = await supabase
    .from('salarycap_contracts')
    .select('owner_id, created_at, updated_at')
    .eq('acquisition_type', 'auction')
    .eq('acquisition_year', 2026)

  // Find owners who have at least one unmodified contract
  const ownerStats: Record<string, { total: number; unmodified: number }> = {}
  for (const c of contracts || []) {
    if (!ownerStats[c.owner_id]) {
      ownerStats[c.owner_id] = { total: 0, unmodified: 0 }
    }
    ownerStats[c.owner_id].total++
    if (c.created_at === c.updated_at) {
      ownerStats[c.owner_id].unmodified++
    }
  }

  // Filter to owners who have ALL contracts unmodified (never saved)
  const ownersNeedingReminder = (owners || []).filter(o => {
    const stats = ownerStats[o.id]
    return stats && stats.unmodified === stats.total // All contracts untouched
  })

  const results: { email: string; name: string; players: number; status: 'sent' | 'error' | 'skipped'; error?: string }[] = []

  for (const owner of ownersNeedingReminder) {
    if (!owner.email) continue

    // If test email specified, only send to that email
    if (testEmail && owner.email !== testEmail) {
      continue
    }

    const playerCount = ownerStats[owner.id]?.total || 0
    const firstName = owner.owner_name.split(' ')[0]

    if (dryRun) {
      results.push({ email: owner.email, name: owner.owner_name, players: playerCount, status: 'skipped' })
      continue
    }

    try {
      await resend.emails.send({
        from: 'Playoff Gauntlet <reminders@playoffgauntlet.com>',
        to: owner.email,
        subject: `Action Required: Set Contract Lengths by ${DEADLINE}`,
        html: generateReminderEmail(firstName, playerCount)
      })

      results.push({ email: owner.email, name: owner.owner_name, players: playerCount, status: 'sent' })
    } catch (err) {
      results.push({
        email: owner.email,
        name: owner.owner_name,
        players: playerCount,
        status: 'error',
        error: err instanceof Error ? err.message : 'Unknown error'
      })
    }
  }

  const sent = results.filter(r => r.status === 'sent').length
  const errors = results.filter(r => r.status === 'error')

  return res.status(200).json({
    success: true,
    sent,
    total: ownersNeedingReminder.length,
    deadline: DEADLINE,
    results,
    errors: errors.length > 0 ? errors : undefined
  })
}
