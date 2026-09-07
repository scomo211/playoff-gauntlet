import { useState, useEffect } from 'react'

// Wednesday, September 9th, 2026 at 8:20 PM Eastern
const KICKOFF_DATE = new Date('2026-09-09T20:20:00-04:00')

interface TimeLeft {
  days: number
  hours: number
  minutes: number
  seconds: number
  total: number
}

function calculateTimeLeft(): TimeLeft {
  const now = new Date()
  const difference = KICKOFF_DATE.getTime() - now.getTime()

  if (difference <= 0) {
    return { days: 0, hours: 0, minutes: 0, seconds: 0, total: 0 }
  }

  return {
    days: Math.floor(difference / (1000 * 60 * 60 * 24)),
    hours: Math.floor((difference / (1000 * 60 * 60)) % 24),
    minutes: Math.floor((difference / (1000 * 60)) % 60),
    seconds: Math.floor((difference / 1000) % 60),
    total: difference,
  }
}

export default function KickoffCountdown() {
  const [timeLeft, setTimeLeft] = useState<TimeLeft>(calculateTimeLeft())

  useEffect(() => {
    const timer = setInterval(() => {
      setTimeLeft(calculateTimeLeft())
    }, 1000)

    return () => clearInterval(timer)
  }, [])

  // Don't show if kickoff has passed
  if (timeLeft.total <= 0) {
    return null
  }

  return (
    <div className="bg-amber-500/20 border border-amber-500/30 rounded-lg px-4 py-2 mb-6">
      <div className="flex items-center justify-center gap-3">
        <span className="text-amber-400 font-medium">Countdown to kickoff</span>
        <div className="flex items-center gap-1">
          <div className="bg-slate-800 rounded px-2 py-0.5 min-w-[2rem] text-center">
            <span className="text-white font-bold">{timeLeft.days}</span>
          </div>
          <span className="text-slate-400 text-xs">d</span>
        </div>
        <div className="flex items-center gap-1">
          <div className="bg-slate-800 rounded px-2 py-0.5 min-w-[2rem] text-center">
            <span className="text-white font-bold">{timeLeft.hours.toString().padStart(2, '0')}</span>
          </div>
          <span className="text-slate-400 text-xs">h</span>
        </div>
        <div className="flex items-center gap-1">
          <div className="bg-slate-800 rounded px-2 py-0.5 min-w-[2rem] text-center">
            <span className="text-white font-bold">{timeLeft.minutes.toString().padStart(2, '0')}</span>
          </div>
          <span className="text-slate-400 text-xs">m</span>
        </div>
        <div className="flex items-center gap-1">
          <div className="bg-slate-800 rounded px-2 py-0.5 min-w-[2rem] text-center">
            <span className="text-white font-bold">{timeLeft.seconds.toString().padStart(2, '0')}</span>
          </div>
          <span className="text-slate-400 text-xs">s</span>
        </div>
      </div>
    </div>
  )
}
