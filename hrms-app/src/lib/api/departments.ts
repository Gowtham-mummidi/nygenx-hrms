import { supabase } from '@/lib/supabase'
import type { Department, Designation } from '@/lib/database.types'

// Works even when the database has no foreign key from departments.head_id to employees:
// the head's name is looked up separately instead of using a join.
async function withHeads(rows: any[]): Promise<Department[]> {
  const ids = [...new Set(rows.map((r) => r.head_id).filter(Boolean))]
  if (ids.length === 0) return rows as Department[]
  const { data: heads } = await supabase.from('employees').select('id, first_name, last_name').in('id', ids)
  const byId = new Map((heads ?? []).map((h) => [h.id, h]))
  return rows.map((r) => {
    const h = byId.get(r.head_id)
    return { ...r, head: h ? { first_name: h.first_name, last_name: h.last_name } : null }
  }) as Department[]
}

export async function fetchDepartments(): Promise<Department[]> {
  try {
    const { data, error } = await supabase.from('departments').select('*').order('name')
    if (!error && data) return await withHeads(data)
  } catch (err) {
    console.error('fetchDepartments error:', err)
  }

  return []
}

export async function createDepartment(input: { name: string; code?: string; description?: string; head_id?: string | null }) {
  const { data, error } = await supabase.from('departments').insert(input).select('*').single()
  if (error) throw error
  return (await withHeads([data]))[0]
}

export async function updateDepartment(id: string, input: Partial<{ name: string; code: string; description: string; head_id: string | null }>) {
  const { data, error } = await supabase.from('departments').update(input).eq('id', id).select('*').single()
  if (error) throw error
  return (await withHeads([data]))[0]
}

export async function deleteDepartment(id: string) {
  const { error } = await supabase.from('departments').delete().eq('id', id)
  if (error) throw error
}

export async function fetchDesignations(): Promise<Designation[]> {
  try {
    let { data, error } = await supabase
      .from('designations')
      .select('*, department:departments(*)')
      .order('level', { ascending: true })

    if (error) {
      const res = await supabase.from('designations').select('*').order('level', { ascending: true })
      data = res.data
      error = res.error
    }

    if (!error && data) {
      return data as Designation[]
    }
  } catch (err) {
    console.error('fetchDesignations error:', err)
  }

  return []
}

export async function createDesignation(input: { name: string; department_id?: string; level?: number }) {
  const { data, error } = await supabase.from('designations').insert(input).select().single()
  if (error) throw error
  return data as Designation
}

export async function updateDesignation(id: string, input: Partial<{ name: string; department_id: string; level: number }>) {
  const { data, error } = await supabase.from('designations').update(input).eq('id', id).select().single()
  if (error) throw error
  return data as Designation
}

export async function deleteDesignation(id: string) {
  const { error } = await supabase.from('designations').delete().eq('id', id)
  if (error) throw error
}