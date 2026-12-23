import { useCallback, useEffect, useMemo, useState } from 'react'
import { CalendarCheck, Check, ClipboardEdit, Loader2, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { PageHeader } from '@/components/shared/page-header'
import { EmptyState } from '@/components/shared/empty-state'
import { TableSkeleton } from '@/components/shared/skeletons'
import { StatusPill } from '@/components/shared/status-pill'
import { useAuth } from '@/features/auth/auth-context'
import { formatDate, formatDateTime, formatTime } from '@/lib/format'
import {
  REGULARIZATION_TYPES,
  cancelRegularization,
  createRegularization,
  decideRegularization,
  fetchCurrentAttendance,
  fetchRegularizations,
  type CurrentAttendance,
  type Regularization,
  type RegularizationType,
} from '@/lib/api/regularization'

const MAX_DAYS_BACK = 7 // keep in step with the limit in the database trigger

function isoDate(d: Date) {
  const offset = d.getTimezoneOffset() * 60000
  return new Date(d.getTime() - offset).toISOString().slice(0, 10)
}

const typeLabel = (t: string) => REGULARIZATION_TYPES.find((x) => x.value === t)?.label ?? t

function requestedTimes(r: Regularization) {
  const parts: string[] = []
  if (r.requested_check_in) parts.push(`In ${formatTime(r.requested_check_in)}`)
  if (r.requested_check_out) parts.push(`Out ${formatTime(r.requested_check_out)}`)
  return parts.length ? parts.join(' · ') : '—'
}

export default function AttendanceRegularizationPage() {
  const { employee, isAdmin, isHR, isManager } = useAuth()
  const canApprove = isAdmin || isHR || isManager

  const [rows, setRows] = useState<Regularization[]>([])
  const [current, setCurrent] = useState<CurrentAttendance[]>([])
  const [loading, setLoading] = useState(true)

  // New request dialog
  const today = new Date()
  const minDate = isoDate(new Date(today.getTime() - MAX_DAYS_BACK * 86400000))
  const maxDate = isoDate(today)
  const [open, setOpen] = useState(false)
  const [date, setDate] = useState(maxDate)
  const [type, setType] = useState<RegularizationType>('missed_checkout')
  const [checkIn, setCheckIn] = useState('')
  const [checkOut, setCheckOut] = useState('')
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)

  // Decision dialog
  const [deciding, setDeciding] = useState<{ row: Regularization; approve: boolean } | null>(null)
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const data = await fetchRegularizations()
      setRows(data)
      setCurrent(await fetchCurrentAttendance(data))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not load requests')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const mine = useMemo(() => rows.filter((r) => r.employee_id === employee?.id), [rows, employee?.id])
  const toReview = useMemo(() => rows.filter((r) => r.employee_id !== employee?.id), [rows, employee?.id])
  const pendingCount = toReview.filter((r) => r.status === 'pending').length

  const selectedType = REGULARIZATION_TYPES.find((t) => t.value === type)!

  const openNew = () => {
    setDate(maxDate)
    setType('missed_checkout')
    setCheckIn('')
    setCheckOut('')
    setReason('')
    setOpen(true)
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!employee?.id) return toast.error('Your employee record was not found')
    if (reason.trim().length < 10) return toast.error('Please explain the reason in at least 10 characters')
    if (selectedType.needsIn && !checkIn) return toast.error('Enter the check-in time')
    if (selectedType.needsOut && !checkOut) return toast.error('Enter the check-out time')
    if (checkIn && checkOut && checkOut <= checkIn) return toast.error('Check-out must be after check-in')

    setSaving(true)
    try {
      await createRegularization({
        employee_id: employee.id,
        date,
        type,
        check_in_time: checkIn || undefined,
        check_out_time: checkOut || undefined,
        reason,
      })
      toast.success('Request submitted for approval')
      setOpen(false)
      load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not submit request')
    } finally {
      setSaving(false)
    }
  }

  const cancel = async (id: string) => {
    try {
      await cancelRegularization(id)
      toast.success('Request cancelled')
      load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not cancel')
    }
  }

  const confirmDecision = async () => {
    if (!deciding) return
    if (!deciding.approve && !comment.trim()) return toast.error('Please add a comment when rejecting')
    setBusy(true)
    try {
      await decideRegularization(deciding.row.id, deciding.approve, comment)
      toast.success(deciding.approve ? 'Request approved and attendance updated' : 'Request rejected')
      setDeciding(null)
      setComment('')
      load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save the decision')
    } finally {
      setBusy(false)
    }
  }

  const currentFor = (r: Regularization) => {
    const a = current.find((c) => c.employee_id === r.employee_id && c.date === r.date)
    if (!a) return 'No record'
    const parts = [a.check_in ? `In ${formatTime(a.check_in)}` : 'No check-in', a.check_out ? `Out ${formatTime(a.check_out)}` : 'No check-out']
    return `${parts.join(' · ')}${a.status ? ` (${a.status})` : ''}`
  }

  const requestTable = (list: Regularization[], review: boolean) =>
    list.length === 0 ? (
      <EmptyState
        title={review ? 'Nothing to review' : 'No requests yet'}
        description={review ? 'Requests from your team will appear here.' : 'Use "Request correction" if a day was recorded wrongly.'}
        icon={CalendarCheck}
      />
    ) : (
      <div className="rounded-xl border bg-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50 text-left text-xs font-semibold text-muted-foreground">
                {review && <th className="px-4 py-3">Employee</th>}
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">Current record</th>
                <th className="px-4 py-3">Requested</th>
                <th className="px-4 py-3">Reason</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {list.map((r) => (
                <tr key={r.id} className="align-top">
                  {review && (
                    <td className="px-4 py-3 whitespace-nowrap">
                      <p className="font-medium text-xs">
                        {r.employee ? `${r.employee.first_name} ${r.employee.last_name}` : 'Employee'}
                      </p>
                      <p className="text-[11px] text-muted-foreground">{r.employee?.employee_code}</p>
                    </td>
                  )}
                  <td className="px-4 py-3 whitespace-nowrap text-xs">{formatDate(r.date)}</td>
                  <td className="px-4 py-3 text-xs">{typeLabel(r.type)}</td>
                  <td className="px-4 py-3 text-xs text-muted-foreground">{currentFor(r)}</td>
                  <td className="px-4 py-3 text-xs">{requestedTimes(r)}</td>
                  <td className="px-4 py-3 text-xs max-w-[220px]">
                    <p className="line-clamp-2">{r.reason}</p>
                    {r.reviewer_comment && (
                      <p className="mt-1 text-[11px] text-muted-foreground">
                        {r.reviewer ? `${r.reviewer.first_name}: ` : 'Reviewer: '}
                        {r.reviewer_comment}
                      </p>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <StatusPill status={r.status} />
                    {r.reviewed_at && <p className="mt-1 text-[11px] text-muted-foreground">{formatDateTime(r.reviewed_at)}</p>}
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    {review && r.status === 'pending' && (
                      <div className="flex justify-end gap-1.5">
                        <Button size="sm" className="h-8 gap-1 text-xs" onClick={() => { setComment(''); setDeciding({ row: r, approve: true }) }}>
                          <Check className="h-3.5 w-3.5" /> Approve
                        </Button>
                        <Button size="sm" variant="outline" className="h-8 gap-1 text-xs" onClick={() => { setComment(''); setDeciding({ row: r, approve: false }) }}>
                          <X className="h-3.5 w-3.5" /> Reject
                        </Button>
                      </div>
                    )}
                    {!review && r.status === 'pending' && (
                      <Button size="sm" variant="outline" className="h-8 text-xs" onClick={() => cancel(r.id)}>
                        Cancel
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    )

  return (
    <div className="space-y-6">
      <PageHeader
        title="Attendance Regularization"
        description={`Ask for a correction if a day was recorded wrongly. Requests are allowed for the last ${MAX_DAYS_BACK} days.`}
        actions={
          <Button onClick={openNew} className="gap-2">
            <ClipboardEdit className="h-4 w-4" /> Request correction
          </Button>
        }
      />

      {loading ? (
        <TableSkeleton rows={4} />
      ) : (
        <Tabs defaultValue={canApprove && pendingCount > 0 ? 'review' : 'mine'}>
          <TabsList>
            <TabsTrigger value="mine">My requests ({mine.length})</TabsTrigger>
            {canApprove && <TabsTrigger value="review">Approvals{pendingCount > 0 ? ` (${pendingCount})` : ''}</TabsTrigger>}
          </TabsList>
          <TabsContent value="mine" className="mt-4">{requestTable(mine, false)}</TabsContent>
          {canApprove && <TabsContent value="review" className="mt-4">{requestTable(toReview, true)}</TabsContent>}
        </Tabs>
      )}

      {/* New request */}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="w-[calc(100vw-2rem)] max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Request attendance correction</DialogTitle>
            <DialogDescription>Your manager or HR will review it. Nothing changes until it is approved.</DialogDescription>
          </DialogHeader>
          <form onSubmit={submit} className="space-y-4">
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Date *</Label>
              <Input type="date" min={minDate} max={maxDate} value={date} onChange={(e) => setDate(e.target.value)} required className="h-9 text-xs" />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">What needs correcting? *</Label>
              <Select value={type} onValueChange={(v) => setType(v as RegularizationType)}>
                <SelectTrigger className="h-9 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {REGULARIZATION_TYPES.map((t) => (
                    <SelectItem key={t.value} value={t.value} className="text-xs">{t.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">Check-in time{selectedType.needsIn ? ' *' : ''}</Label>
                <Input type="time" value={checkIn} onChange={(e) => setCheckIn(e.target.value)} className="h-9 text-xs" />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">Check-out time{selectedType.needsOut ? ' *' : ''}</Label>
                <Input type="time" value={checkOut} onChange={(e) => setCheckOut(e.target.value)} className="h-9 text-xs" />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Reason * (at least 10 characters)</Label>
              <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} className="text-xs" placeholder="For example: face scan failed at the gate, I was at a client site." />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={() => setOpen(false)} disabled={saving}>Cancel</Button>
              <Button type="submit" size="sm" disabled={saving}>
                {saving && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}Submit request
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Approve / reject */}
      <Dialog open={!!deciding} onOpenChange={(o) => !o && setDeciding(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{deciding?.approve ? 'Approve request' : 'Reject request'}</DialogTitle>
            <DialogDescription>
              {deciding && (
                <>
                  {deciding.row.employee ? `${deciding.row.employee.first_name} ${deciding.row.employee.last_name}` : 'Employee'} ·{' '}
                  {formatDate(deciding.row.date)} · {typeLabel(deciding.row.type)}
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          {deciding && (
            <Card><CardContent className="p-3 text-xs space-y-1">
              <p><span className="text-muted-foreground">Current: </span>{currentFor(deciding.row)}</p>
              <p><span className="text-muted-foreground">Requested: </span>{requestedTimes(deciding.row)}</p>
              <p><span className="text-muted-foreground">Reason: </span>{deciding.row.reason}</p>
            </CardContent></Card>
          )}
          <div className="space-y-1.5">
            <Label className="text-xs font-semibold">Comment{deciding?.approve ? ' (optional)' : ' *'}</Label>
            <Textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={2} className="text-xs" />
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setDeciding(null)} disabled={busy}>Back</Button>
            <Button size="sm" variant={deciding?.approve ? 'default' : 'destructive'} onClick={confirmDecision} disabled={busy}>
              {busy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              {deciding?.approve ? 'Approve' : 'Reject'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
