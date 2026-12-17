export async function server(path, data, signal) {
  const init =
    data === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data),
        }
  let r
  try {
    r = await fetch('/api/' + path, { ...init, signal, redirect: 'error', cache: 'no-store' })
  } catch (err) {
    if (signal?.aborted) throw err
    throw new Error('无法连接 Aster 后端，请检查本地服务。')
  }
  if (!r.ok) {
    let error = await r.json().catch(() => ({}))
    throw Object.assign(new Error(error.error || '服务暂时不可用，请稍后重试。'), { status: r.status })
  }
  return r
}
export async function request(path, data) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 35_000)
  try {
    const r = await server(path, data, controller.signal)
    return await r.json()
  } catch (e) {
    if (controller.signal.aborted) throw new Error('等待数据库操作超时，请刷新确认保存状态。')
    throw e
  } finally {
    clearTimeout(timer)
  }
}
export async function execute(action, fields, signal, progress = () => {}) {
  const controller = new AbortController()
  const cancel = () => controller.abort(signal.reason)
  if (signal?.aborted) cancel()
  else signal?.addEventListener('abort', cancel, { once: true })
  const maxTime = action === 'probe' || action === 'models' ? 40_000 : 320_000
  let timer = setTimeout(() => controller.abort(), 15_000)
  let phase = '连接 Aster 后端'
  let reader
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    const r = await server('agent', { action, ...fields }, controller.signal)
    clearTimeout(timer)
    timer = setTimeout(() => controller.abort(), maxTime)
    reader = r.body.getReader()
    while (true) {
      const { done, value } = await reader.read()
      buffer += decoder.decode(value, { stream: !done })
      const lines = buffer.split('\n')
      buffer = lines.pop()
      if (done && buffer) lines.push(buffer)
      for (const line of lines) {
        if (!line.trim()) continue
        const event = JSON.parse(line)
        if (event.type === 'phase') {
          phase = event.message
          progress(event)
        }
        if (event.type === 'activity') {
          progress(event)
        }
        if (event.type === 'error') throw new Error(event.message)
        if (event.type === 'result') return event.value
      }
      if (done) throw new Error('服务连接中断，未收到完整结果。')
    }
  } catch (e) {
    if (controller.signal.aborted && !signal?.aborted)
      throw new Error(`等待超时（${phase}）。请检查接口状态后再试。`)
    throw e
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
    reader?.releaseLock()
  }
}

// Each preview has an independent queue and a compare-and-swap revision.
// During rapid typing only the latest pending snapshot needs to be committed.
export function previewQueue(status) {
  const stores = new Map()
  function find(p) {
    if (!stores.has(p.id)) stores.set(p.id, { id: p.id, data: p.data || {}, rev: p.stateRev || 0 })
    return stores.get(p.id)
  }
  function announce() {
    const all = [...stores.values()]
    status(all.find((s) => s.error)?.error || (all.some((s) => s.saving) ? '正在保存' : '已保存到数据库'))
  }
  function push(p, data) {
    const s = find(p)
    s.data = data
    s.pending = true
    if (s.saving) return s.saving
    s.error = ''
    s.saving = (async () => {
      while (s.pending) {
        s.pending = false
        const saved = await request('preview', { id: s.id, rev: s.rev, data: s.data })
        s.rev = saved.rev
      }
    })()
      .catch((e) => {
        s.error = e.message
        s.pending = true
      })
      .finally(() => {
        s.saving = null
        announce()
      })
    announce()
    return s.saving
  }
  return {
    data: (p) => find(p).data,
    push,
    dirty: () => [...stores.values()].some((s) => s.pending || s.saving),
    retry: () => {
      for (const s of stores.values()) if (s.error) push(s, s.data)
    },
    async flush(p) {
      const s = find(p)
      await s.saving
      if (s.error) throw new Error(s.error)
    },
    forget(id) {
      stores.delete(id)
      announce()
    },
  }
}
