import type { TKey } from '@/lib/i18n'

/** The seventeen channel groups, gathered into ten pages. `groups` are labels
 *  from lib/channelGroups; the first page draws its own traces instead. */
export const VIEWS: { id: string; label: TKey; groups: string[] }[] = [
  { id: 'general', label: 'tabGeneral', groups: ['General'] },
  { id: 'delta', label: 'tabDelta', groups: ['Delta'] },
  { id: 'laps', label: 'tabLaps', groups: ['Laps'] },
  { id: 'events', label: 'tabEvents', groups: ['Events'] },
  { id: 'braking', label: 'tabBraking', groups: ['Braking'] },
  { id: 'corners', label: 'viewCorners', groups: ['Corner Speed'] },
  { id: 'gg', label: 'tabGg', groups: ['G-G'] },
  { id: 'tyres', label: 'tyres', groups: ['Tyre Temp', 'Tyre Pressure', 'Wheel Speed', 'Wheel Spin'] },
  { id: 'chassis', label: 'viewChassis', groups: ['Ride Height', 'Rake', 'Shocks', 'Shocks Hist', 'Adjustments'] },
  { id: 'setup', label: 'tabSetup', groups: ['Setup'] },
]
