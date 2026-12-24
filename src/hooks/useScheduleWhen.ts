import { useMemo, useState } from 'react'
import { displayZone, nextCronRun, presetCron, validateCron, type SchedulePreset } from '../lib/schedule'

const DEFAULT_CRON = '0 6 * * *'

/** State and derived cron of the schedule "When" picker (src/components/ScheduleFields.tsx). The reference time is captured once per dialog opening. */
export function useScheduleWhen() {
  const [preset, setPreset] = useState<SchedulePreset>('daily')
  const [localHour, setLocalHour] = useState(8)
  const [localWeekday, setLocalWeekday] = useState(1)
  const [customCron, setCustomCron] = useState(DEFAULT_CRON)
  // Reference time for the local→UTC conversion and the "next run" hint, captured once per dialog opening.
  const [now] = useState(() => Date.now())
  const zone = useMemo(() => displayZone(null), [])
  // The pickers work in the browser's local time; cron is UTC, so convert "8:00 here" to its UTC hour.
  const cron = useMemo(() => {
    if (preset === 'custom') return customCron.trim()
    const local = new Date(now)
    local.setHours(localHour, 0, 0, 0)
    if (preset === 'weekly') local.setDate(local.getDate() + ((localWeekday - local.getDay() + 7) % 7))
    return presetCron(preset, { hour: local.getUTCHours(), weekday: local.getUTCDay() })
  }, [preset, customCron, localHour, localWeekday, now])
  const cronCheck = useMemo(() => validateCron(cron, now), [cron, now])
  const nextLocal = useMemo(() => (cronCheck.ok ? nextCronRun(cronCheck.expr, now) : null), [cronCheck, now])
  return {
    preset,
    setPreset,
    localHour,
    setLocalHour,
    localWeekday,
    setLocalWeekday,
    customCron,
    setCustomCron,
    now,
    zone,
    cron,
    cronCheck,
    nextLocal,
  }
}
export type ScheduleWhen = ReturnType<typeof useScheduleWhen>
