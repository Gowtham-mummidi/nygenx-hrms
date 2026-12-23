import { supabase } from '@/lib/supabase'

export type RegularizationType =
  | 'missed_checkin'
  | 'missed_checkout'
  | 'wrong_times'
  | 'mark_present'
  | 'work_from_home'
  | 'wrongly_absent'

export type RegularizationStatus = 'pending' | 'approved' | 'rejected' | 'cancelled'

export const REGULARIZATION_TYPES: { value: RegularizationType; label: string; needsIn: boolean; needsOut: boolean }[] = [
  { value: 'missed_checkin', label: 'Missed check-in', needsIn: true, needsOut: false },
  { value: 'missed_checkout', label: 'Missed check-out', needsIn: false, needsOut: true },
  { value: 'wrong_times', label: 'Wrong check-in / check-out times', needsIn: true, needsOut: true },
  { value: 'mark_present', label: 'Mark me present', needsIn: false, needsOut: false },
  { value: 'work_from_home', label: 'Worked from home / on duty', needsIn: false, needsOut: false },
  { value: 'wrongly_absent', label: 'Wrongly marked absent or late', needsIn: false, needsOut: false },
]

export interface Regularization {
  id: string
  employee_id: string
  date: string
  type: RegularizationType
  requested_check_in: string | null
  requested_check_out: string | null
  reason: string
  status: RegularizationStatus
  reviewed_by: string | null
  reviewer_comment: string | null
  reviewed_at: string | null
  created_at: string
  employee?: { first_name: string; last_name: string; employee_code?: string | null } | null
  reviewer?: { first_name: string; last_name: string } | null
}

export interface CurrentAttendance {
  employee_id: string
  date: string
  check_in: string | null
  check_out: string | null
  status: string | null
}

const SELECT =
  '*, employee:employees!employee_id(first_name, last_name, employee_code), reviewer:employees!reviewed_by(first_name, last_name)'

// Which rows come back is decided by the database access rules, not by this code.
export async function fetchRegularizations(): Promise<Regularization[]> {
  let { data, error } = await supabase
    .from('attendance_regularizations')
    .select(SELECT)
    .order('created_at', { ascending: false })

  if (error) {
    // Still show the requests if the name join is unavailable
    const res = await supabase
      .from('attendance_regularizations')
      .select('*')
      .order('created_at', { ascending: false })
    if (res.error) throw new Error(res.error.message)
    data = res.data as typeof data
  }
  return (data ?? []) as Regularization[]
}

export async function fetchCurrentAttendance(rows: Regularization[]): Promise<CurrentAttendance[]> {
  if (rows.length === 0) return []
  const employeeIds = [...new Set(rows.map((r) => r.employee_id))]
  const dates = [...new Set(rows.map((r) => r.date))]
  const { data } = await supabase
    .from('attendance')
    .select('employee_id, date, check_in, check_out, status')
    .in('employee_id', employeeIds)
    .in('date', dates)
  return (data ?? []) as CurrentAttendance[]
}

export interface RegularizationInput {
  employee_id: string
  date: string
  type: RegularizationType
  check_in_time?: string // HH:MM
  check_out_time?: string // HH:MM
  reason: string
}

// Combines the chosen date and a time into a timestamp in the user's own time zone
function toIso(date: string, time?: string) {
  return time ? new Date(`${date}T${time}:00`).toISOString() : null
}

export async function createRegularization(input: RegularizationInput) {
  const { error } = await supabase.from('attendance_regularizations').insert({
    employee_id: input.employee_id,
    date: input.date,
    type: input.type,
    requested_check_in: toIso(input.date, input.check_in_time),
    requested_check_out: toIso(input.date, input.check_out_time),
    reason: input.reason.trim(),
  })
  if (error) {
    if (error.code === '23505') throw new Error('You already have a pending request for this date')
    throw new Error(error.message)
  }
}

export async function cancelRegularization(id: string) {
  const { error } = await supabase
    .from('attendance_regularizations')
    .update({ status: 'cancelled', updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('status', 'pending')
  if (error) throw new Error(error.message)
}

export async function decideRegularization(id: string, approve: boolean, comment?: string) {
  const { error } = await supabase.rpc('decide_attendance_regularization', {
    p_id: id,
    p_approve: approve,
    p_comment: comment?.trim() || null,
  })
  if (error) throw new Error(error.message)
}
