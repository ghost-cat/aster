import test from 'node:test'
import assert from 'node:assert/strict'
import { browser, app, studio, wait } from './helpers.mjs'
import { previewSpec, templates } from '../src/catalog.js'
const lib = browser()
const { compile, sandboxDoc } = lib.asterCompile
function demo(p, data = {}) {
  return app(sandboxDoc(compile(p, undefined, 'qa'), data, 'unit'))
}
const query = (w, sel) => w.document.querySelector(sel)
function click(w, sel) {
  let el = query(w, sel)
  assert.ok(el, 'Missing ' + sel)
  el.click()
}
function entries(w) {
  let obj = {}
  for (let i = 0; i < w.localStorage.length; i++) {
    let k = w.localStorage.key(i)
    obj[k] = w.localStorage.getItem(k)
  }
  return obj
}
const allText = (w) => query(w, 'main').textContent
const entry = (w, sel, v) => {
  const el = query(w, sel)
  assert.ok(el, sel)
  el.value = v
  el.dispatchEvent(new w.Event('input', { bubbles: true }))
}
test('gallery previews remain interactive and compatible with v1 archives', async () => {
  for (const { kind } of templates) {
    const p = previewSpec(kind)
    const src = compile(p)
    assert.doesNotThrow(() => new Function(src.split('<script>')[1].split('</script>')[0]), kind)
    const w = demo(p)
    assert.ok(allText(w).trim().length > 4, kind)
    assert.ok(query(w, 'button'), kind)
    await w.happyDOM.close()
  }
  assert.equal(templates.length, 12)
})
const demoHtml =
  '<!doctype html><html><head><title>工作台</title></head><body><main><input id="item"><button id="save">添加</button><span></span></main><script>const out=document.querySelector("span");out.textContent=localStorage.getItem("task")||"";document.querySelector("#save").onclick=()=>{out.textContent=document.querySelector("#item").value;localStorage.setItem("task",out.textContent)}</script></body></html>'
function fixtureSources(html) {
  const files = {}
  for (const [tag, path, reference] of [
    ['style', 'styles/main.css', '<link rel="stylesheet" href="styles/main.css">'],
    ['script', 'scripts/main.js', '<script src="scripts/main.js"></script>'],
  ]) {
    html = html.replace(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`), (_, content) => {
      files[path] = content
      return reference
    })
  }
  return { 'index.html': html, ...files }
}
function fakeAPI({ limitFirstEdit = false, manual = false } = {}) {
  const calls = []
  const project = {
    id: 'app1',
    name: '工作台',
    rev: 0,
    stateRev: 0,
    data: {},
    updated: Date.now(),
    versions: [],
  }
  const jobs = new Map()
  let currentJob
  let draft = ''
  let settings = { protocol: 'auto', model: '' }
  const respond = (x, status = 200) => new Response(JSON.stringify(x), { status })
  const progress = (steps) =>
    Object.assign(currentJob, { status: 'running', steps, revision: currentJob.revision + 1 })
  const fail = (message, steps = []) =>
    Object.assign(currentJob, { status: 'failed', message, steps, revision: currentJob.revision + 1 })
  const reply = (text) => Object.assign(currentJob, { status: 'succeeded', reply: text, revision: currentJob.revision + 1 })
  const finish = (
    source = demoHtml,
    activity = currentJob.steps,
    summary = '添加与保存任务',
    job = currentJob,
  ) => {
    if (job.draft) project.id = job.projectId
    project.versions.push({
      id: 'v' + ++project.rev,
      text: job.text,
      summary,
      spec: { kind: 'custom', title: '工作台', protocol: 'responses', model: 'text-unit' },
      html: source,
      activity,
    })
    Object.assign(job, { status: 'succeeded', steps: activity, revision: job.revision + 1 })
    if (job.draft && draft === job.text) draft = ''
  }
  const handler = async (url, init) => {
    const req = JSON.parse(init.body || '{}')
    calls.push({ url, ...req })
    if (url === '/api/workspace')
      return respond({
        items: project.rev ? [project] : [],
        settings: { ...settings, draft },
        jobs: currentJob && currentJob.status !== 'succeeded' ? [currentJob] : [],
        chats: [...jobs.values()].filter((job) => job.reply),
        service: { configured: true, base: 'http://localhost:62214/v1' },
      })
    if (url === '/api/draft') {
      draft = req.text
      return respond({ ok: true })
    }
    if (url === '/api/settings') {
      settings = {
        ...settings, provider: req.provider, model: req.model, protocol: req.protocol,
        baseUrl: req.provider === 'deepseek' ? 'https://api.deepseek.com' : req.baseUrl,
        [req.provider + 'Configured']: Boolean(req.apiKey),
      }
      return respond(settings)
    }
    if (url.startsWith(`/api/projects/${project.id}/file`)) {
      const path = new URL(url, 'http://localhost').searchParams
      const latest = project.versions.at(-1)
      if (init.method === 'POST') {
        assert.equal(req.rev, project.rev)
        assert.equal(req.version, latest.id)
        assert.equal(req.path, 'styles/main.css')
        project.versions.push({
          id: 'v' + ++project.rev,
          summary: req.path,
          spec: { kind: 'custom', source: 'manual', files: true },
          html: latest.html.replace(/<style>[\s\S]*?<\/style>/, () => `<style>${req.content}</style>`),
        })
        return respond(project)
      }
      assert.equal(path.get('version'), latest.id)
      const files = fixtureSources(latest.html)
      if (path.has('path')) return respond({ path: path.get('path'), content: files[path.get('path')] })
      const tree = [{ name: 'index.html', path: 'index.html', type: 'file' }]
      for (const [dir, name] of [['scripts', 'main.js'], ['styles', 'main.css']]) {
        if (`${dir}/${name}` in files) {
          tree.push({ name: dir, path: dir, type: 'directory', children: [{ name, path: `${dir}/${name}`, type: 'file' }] })
        }
      }
      return respond({ entry: 'index.html', tree })
    }
    if (url === '/api/preview') {
      assert.equal(req.rev, project.stateRev)
      project.data = req.data
      return respond({ rev: ++project.stateRev })
    }
    if (url === '/api/projects' && req.action === 'template') {
      project.name = req.name
      project.versions.push({
        id: 'v' + ++project.rev,
        text: '',
        summary: '',
        spec: { kind: 'custom', title: req.name, source: 'template', files: true },
        html: req.html,
      })
      return respond(project)
    }
    if (url === '/api/agent/jobs') {
      if (jobs.has(req.jobId)) return respond(jobs.get(req.jobId), 202)
      currentJob = {
        id: req.jobId,
        projectId: req.id || req.session,
        draft: !req.id,
        text: req.text,
        status: 'queued',
        started: Date.now(),
        revision: 1,
        steps: [{ type: 'phase', message: '已提交，等待生成' }],
      }
      jobs.set(req.jobId, currentJob)
      if (currentJob.draft) draft = req.text
      return respond(currentJob, 202)
    }
    const route = /^\/api\/agent\/jobs\/([^/]+)(\/cancel)?$/.exec(url)
    if (route) {
      const job = jobs.get(route[1])
      if (!job) return respond({ error: '未找到生成任务。' }, 404)
      if (route[2]) {
        if (['queued', 'running'].includes(job.status)) {
          job.status = 'cancelled'
          job.revision++
        }
        return respond(job)
      }
      if (!manual && job.status === 'queued') {
        if (!job.draft && limitFirstEdit) {
          limitFirstEdit = false
          fail('AI 网关正在限流，请稍后重试。')
        } else finish(demoHtml, job.steps, '添加与保存任务', job)
      }
      return respond({ job, project: job.status === 'succeeded' && !job.reply ? project : null })
    }
    throw Error('Unexpected request ' + url)
  }
  return { handler, calls, project, progress, finish, fail, reply, job: () => currentJob }
}
async function until(check, info = 'Timed out') {
  for (let n = 0; n < 250; n++) {
    if (check()) return
    await wait(20)
  }
  assert.fail(info)
}
test('create, save, recover from rate limit, modify and reload', async (t) => {
  const { handler, calls, project } = fakeAPI({ limitFirstEdit: true })
  const w = studio(handler)
  t.after(() => w.happyDOM.close())
  await until(() => query(w, '.suggestions button'))
  click(w, '.suggestions button:nth-child(2)')
  await wait(50)
  assert.match(query(w, '.hero textarea').value, /待办/)
  click(w, '.submit')
  await until(() => query(w, 'iframe.live'), 'No application preview')
  await wait(90)
  const frame = query(w, 'iframe.live')
  assert.equal(frame.getAttribute('sandbox'), 'allow-scripts')
  assert.match(frame.srcdoc, /connect-src 'none'/)
  const a = app(frame.srcdoc)
  t.after(() => a.happyDOM.close())
  entry(a, '#item', '测试持续保存')
  click(a, '#save')
  assert.match(allText(a), /测试持续保存/)
  const token = frame.srcdoc.match(/token:\s*"([^"]+)"/)[1]
  const send = (source, k) =>
    w.dispatchEvent(
      new w.MessageEvent('message', {
        source,
        data: { type: 'aster-state', token: k, values: entries(a) },
      }),
    )
  send(null, token)
  send(frame.contentWindow, 'wrong-token')
  assert.equal(calls.filter((r) => r.url === '/api/preview').length, 0)
  send(frame.contentWindow, token)
  await until(() => project.stateRev === 1)
  assert.equal(project.data.task, '测试持续保存')
  assert.equal(w.localStorage.length, 0)
  click(w, '[aria-label="刷新预览"]')
  await wait(90)
  assert.match(query(w, 'iframe.live').srcdoc, /测试持续保存/)
  click(w, '.hints button')
  await wait(50)
  click(w, '.mini .submit')
  await until(() => w.document.body.textContent.includes('AI 网关正在限流'))
  assert.equal(project.versions.length, 1)
  assert.match(query(w, '.history .generationFailure').textContent, /AI 网关正在限流/)
  assert.equal(query(w, '.stage .generationFailure'), null)
  assert.match(query(w, 'iframe.live').srcdoc, /测试持续保存/)
  click(w, '.generationFailure .primary')
  await until(() => w.document.querySelectorAll('.turn .modelReceipt').length === 2)
  const turns = calls.filter((r) => r.url === '/api/agent/jobs')
  assert.deepEqual(
    turns.map((r) => [r.id, r.rev]),
    [
      ['', 0],
      [project.id, 1],
      [project.id, 1],
    ],
  )
  assert.match(query(w, '.modelReceipt').textContent, /text-unit/)
  assert.doesNotMatch(query(w, '.history').textContent, /版本\s*\d+|当前版本/)
  const second = studio(handler)
  t.after(() => second.happyDOM.close())
  await until(() => query(second, '.projectCard'))
  click(second, '.projectCard .templateCard')
  await until(() => query(second, 'iframe.live'))
  assert.match(query(second, 'iframe.live').srcdoc, /测试持续保存/)
})
test('opening a template shows its live preview before any AI conversation', async (t) => {
  const { handler, calls, project } = fakeAPI()
  const w = studio(handler)
  t.after(() => w.happyDOM.close())
  await until(() => query(w, '.templateCard'))
  click(w, '.templateCard')
  await until(() => query(w, 'iframe.live'))
  const seed = calls.find((r) => r.action === 'template')
  assert.equal(seed.name, templates[0].title)
  assert.match(seed.html, /旅行计划助手/)
  assert.match(query(w, 'iframe.live').srcdoc, /旅行计划助手/)
  assert.equal(query(w, '[aria-label="更换配图"]'), null)
  assert.match(query(w, '.history').textContent, /已打开模板/)
  const composer = () => query(w, 'textarea[aria-label="对话消息"]')
  assert.equal(composer().value, '')
  assert.equal(query(w, '.history .bubble'), null)
  click(w, '.switch button:nth-child(2)')
  await until(() => query(w, '.codearea')?.value === fixtureSources(seed.html)['index.html'])
  assert.doesNotMatch(query(w, '.codearea').value, /<style>|<script>/)
  assert.match(query(w, '.filetree').textContent, /index\.html.*scripts.*styles/)
  click(w, '.switch button:nth-child(1)')
  assert.equal(
    calls.some((r) => r.url === '/api/agent/jobs'),
    false,
  )
  click(w, '.hints button')
  await until(() => composer().value !== '')
  const instruction = composer().value
  click(w, '.mini .submit')
  await until(() => query(w, '.modelReceipt'))
  const edits = calls.filter((r) => r.url === '/api/agent/jobs')
  assert.deepEqual(
    edits.map(({ text, id, rev }) => ({ text, id, rev })),
    [{ text: instruction, id: project.id, rev: 1 }],
  )
  assert.equal(project.versions[0].html, seed.html)
  assert.equal(project.versions.length, 2)
  assert.doesNotMatch(query(w, '.history').textContent, /还原|模板原版|版本\s*\d+|当前版本/)
  assert.match(query(w, 'iframe.live').srcdoc, /工作台/)
})

test('generated sites browse real files through the Agent API', async (t) => {
  const { project, handler, calls } = fakeAPI()
  const respond = (data) => new Response(JSON.stringify(data))
  const files = {
    'index.html': '<html><head><link rel="stylesheet" href="styles/main.css"></head></html>',
    'styles/main.css': 'body { color: blue; }',
  }
  project.rev = 1
  project.versions.push({ id: 'source-v1', text: '生成页面', spec: { title: '工作台', kind: 'custom', files: true }, html: demoHtml })
  const w = studio((url, init) => {
    if (!url.startsWith(`/api/projects/${project.id}/`)) return handler(url, init)
    calls.push({ url })
    const query = new URL(url, 'http://localhost').searchParams
    assert.equal(query.get('version'), 'source-v1')
    if (url.includes('/files?')) return respond({
      entry: 'index.html',
      tree: [
        { path: 'index.html', name: 'index.html', type: 'file' },
        { path: 'styles', name: 'styles', type: 'directory', children: [{ path: 'styles/main.css', name: 'main.css', type: 'file' }] },
      ],
    })
    return respond({ path: query.get('path'), content: files[query.get('path')] })
  }, `studio/${project.id}`)
  t.after(() => w.happyDOM.close())
  await until(() => query(w, 'iframe.live'))
  assert.equal(calls.some(({ url }) => url.includes('/files?')), false)
  click(w, '.switch button:nth-child(2)')
  await until(() => query(w, '.codearea')?.value === files['index.html'])
  click(w, '.filetree button[aria-expanded="false"]')
  await until(() => query(w, '.filetree li li button'))
  click(w, '.filetree li li button')
  await until(() => query(w, '.codearea')?.value === files['styles/main.css'])
})

test('settings select DeepSeek, save its key, and reopen with a blank password field', async (t) => {
  const { handler, calls } = fakeAPI()
  const w = studio(handler)
  t.after(() => w.happyDOM.close())
  await until(() => query(w, 'button[aria-label="设置"]'))
  click(w, 'button[aria-label="设置"]')
  await until(() => query(w, '.formStack select'))
  const modal = query(w, 'dialog[aria-label="AI 设置"]')
  assert.ok(modal.querySelector('.settingsModels'))
  assert.ok(modal.querySelector('.settingsActions'))
  assert.doesNotMatch(modal.textContent, /导入旧项目/)
  assert.equal(modal.querySelector('input[type="file"]'), null)
  const provider = query(w, '.formStack select')
  provider.value = 'deepseek'
  provider.dispatchEvent(new w.Event('change', { bubbles: true }))
  await until(() => query(w, 'input[type="url"]')?.value === 'https://api.deepseek.com')
  const input = query(w, 'input[type="password"]')
  Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set.call(input, 'sk-demo')
  input.dispatchEvent(new w.Event('input', { bubbles: true }))
  click(w, '.formStack button.primary')
  await until(() => !query(w, 'input[type="password"]'))
  const sent = calls.find(({ url }) => url === '/api/settings')
  assert.equal(sent.provider, 'deepseek')
  assert.equal(sent.protocol, 'chat')
  assert.equal(sent.apiKey, 'sk-demo')
  click(w, 'button[aria-label="设置"]')
  await until(() => query(w, 'input[type="password"]'))
  assert.equal(query(w, 'input[type="password"]').value, '')
  assert.match(query(w, 'input[type="password"]').placeholder, /已保存/)
})

test('workspace export downloads the current source ZIP and allows retry after an error', async (t) => {
  const { project, handler } = fakeAPI()
  project.rev = 2
  for (const id of ['older', 'current']) {
    project.versions.push({ id, text: '生成页面', spec: { title: '工作台', kind: 'custom', files: true }, html: demoHtml })
  }
  const archive = Uint8Array.of(0x50, 0x4b, 0x03, 0x04, 0, 0xff)
  const requests = []
  const w = studio((url, init) => {
    if (!url.includes('/archive?')) return handler(url, init)
    requests.push({ url, method: init.method, body: init.body })
    if (requests.length === 1) return new Response(JSON.stringify({ error: '项目已更新' }), { status: 409 })
    return new Response(archive, { headers: { 'Content-Type': 'application/zip' } })
  }, `studio/${project.id}`)
  t.after(() => w.happyDOM.close())
  let blob, filename
  w.URL.createObjectURL = (value) => {
    blob = value
    return 'blob:https://aster.test/source'
  }
  w.HTMLAnchorElement.prototype.click = function () {
    filename = this.download
  }

  await until(() => query(w, 'button.export'))
  const button = query(w, 'button.export')
  assert.equal(button.getAttribute('aria-label'), '导出源码 ZIP')
  click(w, 'button.export')
  await until(() => query(w, '.toast')?.textContent.includes('项目已更新') && !button.disabled)
  assert.equal(filename, undefined)
  click(w, 'button.export')
  await until(() => filename)
  assert.equal(filename, '工作台.zip')
  assert.equal(blob.type, 'application/zip')
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), archive)
  const expected = { url: `/api/projects/${project.id}/archive?version=current`, method: undefined, body: undefined }
  assert.deepEqual(requests, [expected, expected])
})

test('plain project chat restores its reply and leaves the current preview mounted', async (t) => {
  const { handler, project, calls, reply, job } = fakeAPI({ manual: true })
  const w = studio(handler)
  t.after(() => w.happyDOM.close())
  await until(() => query(w, '.templateCard'))
  click(w, '.templateCard')
  await until(() => query(w, 'iframe.live'))
  const preview = query(w, 'iframe.live')
  const original = project.versions[0].html
  const input = query(w, '.mini textarea')
  Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, 'value').set.call(input, '你好')
  input.dispatchEvent(new w.Event('input', { bubbles: true }))
  click(w, '.mini .submit')
  await until(() => job()?.text === '你好')
  assert.equal(calls.find(({ url }) => url === '/api/agent/jobs').conversation, true)
  reply('你好！有什么可以帮你？')
  await until(() => query(w, '.chatReply'))
  assert.equal(query(w, '.chatReply').textContent, '你好！有什么可以帮你？')
  assert.equal(query(w, '.taskActivity'), null)
  assert.equal(query(w, 'iframe.live'), preview)
  assert.equal(project.versions.length, 1)
  assert.equal(project.versions[0].html, original)

  const reloaded = studio(handler, `studio/${project.id}`)
  t.after(() => reloaded.happyDOM.close())
  await until(() => query(reloaded, '.chatReply'))
  assert.equal(query(reloaded, '.history .bubble').textContent, '你好')
  assert.equal(query(reloaded, '.chatReply').textContent, '你好！有什么可以帮你？')
})

test('manual code edits survive a failed save, publish a new version and update the preview', async (t) => {
  const { handler, project, calls } = fakeAPI()
  let rejected = false
  const w = studio((url, init) => {
    if (init.method === 'POST' && url.endsWith('/file') && !rejected) {
      rejected = true
      return new Response(JSON.stringify({ error: '文件保存失败，请重试。' }), { status: 409 })
    }
    return handler(url, init)
  })
  t.after(() => w.happyDOM.close())
  await until(() => query(w, '.templateCard'))
  click(w, '.templateCard')
  await until(() => query(w, 'iframe.live'))
  const version = project.versions[0].id
  click(w, '.switch button:nth-child(2)')
  const fileButton = (name) => [...w.document.querySelectorAll('.filetree button')].find((b) => b.textContent === name)
  await until(() => fileButton('styles'))
  fileButton('styles').click()
  await until(() => fileButton('main.css'))
  fileButton('main.css').click()
  await until(() => query(w, '.codearea')?.getAttribute('aria-label') === 'styles/main.css 内容')
  const input = query(w, '.codearea')
  assert.equal(input.readOnly, false)
  const value = 'body { color: teal; }'
  Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, 'value').set.call(input, value)
  input.dispatchEvent(new w.Event('input', { bubbles: true }))
  await until(() => query(w, '.filebar').textContent.includes('未保存'))
  click(w, 'button[aria-label="保存文件"]')
  await until(() => query(w, '.fileSaveError')?.textContent.includes('请重试'))
  assert.equal(query(w, '.codearea').value, value)
  click(w, 'button[aria-label="保存文件"]')
  await until(() => query(w, '.history').textContent.includes('已保存代码') && !query(w, '.filebar').textContent.includes('未保存'))
  const edited = calls.find(({ url, content }) => url.endsWith('/file') && content !== undefined)
  assert.deepEqual(edited, { url: `/api/projects/${project.id}/file`, rev: 1, version, path: 'styles/main.css', content: value })
  await until(() => query(w, '.codearea')?.value === value)
  click(w, '.switch button:nth-child(1)')
  await until(() => query(w, 'iframe.live')?.srcdoc.includes(value))
  assert.equal(project.versions.length, 2)
})

test('chat polls progress and only the visible preview loads edited files', async (t) => {
  const { handler, project, progress, finish: complete, job } = fakeAPI({ manual: true })
  const w = studio(handler)
  t.after(() => w.happyDOM.close())
  const finish = (source, steps) => complete(source, steps, '已处理需求')
  const tab = (type) => `.switch button:nth-child(${type === 'preview' ? 1 : 2})`
  const submit = async () => {
    click(w, '.hints button')
    await until(() => query(w, '.mini textarea')?.value)
    click(w, '.mini .submit')
    await until(() => job()?.status === 'queued' && query(w, '.history .taskProgress'))
  }

  await until(() => query(w, '.templateCard'))
  click(w, '.templateCard')
  await until(() => query(w, 'iframe.live'))
  const initialFrame = query(w, 'iframe.live')
  const initialSource = project.versions[0].html
  await submit()
  const preparing = { type: 'phase', message: '正在准备 AI 请求' }
  const read = { type: 'activity', kind: 'read', target: 'index.html', status: 'done' }
  const css = { ...read, target: 'styles/main.css' }
  const script = { ...read, target: 'scripts/main.js' }
  const command = {
    type: 'activity',
    kind: 'command',
    target: 'python3 -B -u agent/worker.py',
    status: 'running',
  }
  const implementation = { type: 'phase', message: '正在生成代码' }
  const saving = { type: 'phase', message: '正在保存网页项目文件' }
  const write = { ...css, kind: 'write' }
  const remove = { ...script, kind: 'delete', target: 'scripts/obsolete.js' }
  progress([preparing, read, css, script, command, implementation])
  await until(() => query(w, '.history [role="status"]')?.textContent.includes('正在生成代码'))
  assert.match(query(w, '.taskControls button').textContent, /停止生成/)
  assert.match(query(w, '.activityOperation').textContent, /执行命令.*进行中/)
  const completed = { ...command, status: 'done' }
  const steps = [preparing, read, css, script, completed, implementation, saving, write, remove]
  progress(steps)
  await until(() => query(w, '.activityTimeline')?.textContent.includes('写入文件'))
  assert.match(query(w, '.activityOperation').textContent, /读取文件.*index\.html/)
  assert.match(query(w, '.activityTimeline').textContent, /写入文件styles\/main\.css/)
  assert.match(query(w, '.activityTimeline').textContent, /删除文件scripts\/obsolete\.js/)
  click(w, '.activityOperation button')
  await until(() => query(w, '.activityTimeline')?.textContent.includes('已完成'))
  assert.equal(w.document.querySelectorAll('.activityOperation code').length, 6)
  assert.equal(query(w, '.stage .taskProgress'), null)
  assert.equal(query(w, 'iframe.live'), initialFrame)
  finish(initialSource, steps)
  await until(() => !query(w, '.taskProgress') && query(w, '.history').textContent.includes('已处理需求'))
  assert.equal(query(w, 'iframe.live'), initialFrame)
  const reloaded = studio(handler)
  t.after(() => reloaded.happyDOM.close())
  await until(() => query(reloaded, '.projectCard'))
  click(reloaded, '.projectCard .templateCard')
  await until(() => query(reloaded, '.activityToggle'))
  assert.equal(query(reloaded, '.activityToggle').textContent, '已处理 9 步')
  assert.equal(query(reloaded, '.activityTimeline'), null)
  click(reloaded, '.activityToggle')
  await until(() => query(reloaded, '.activityTimeline')?.textContent.includes('写入文件'))

  click(w, tab('code'))
  await until(() => query(w, '.codearea')?.value === fixtureSources(initialSource)['index.html'])
  assert.equal(query(w, 'iframe.live'), null)
  const folder = (name) => [...w.document.querySelectorAll('.filetree button')].find((b) => b.textContent === name)
  folder('styles').click()
  await until(() => folder('main.css'))
  folder('main.css').click()
  await until(() => query(w, '.codearea')?.value === fixtureSources(initialSource)['styles/main.css'])
  await submit()
  const editedSource =
    '<!doctype html><html><head><style>body{color:red}</style></head>' +
    '<body><script type="application/json">{"kind":"test"}</script>' +
    '<script>window.example = true</script></body></html>'
  finish(editedSource)
  await until(() => query(w, '.codearea')?.value === fixtureSources(editedSource)['styles/main.css'])
  assert.equal(query(w, tab('code')).classList.contains('on'), true)
  assert.equal(query(w, 'iframe.live'), null)
  folder('scripts').click()
  await until(() => folder('main.js'))
  folder('main.js').click()
  await until(() => query(w, '.codearea')?.value === 'window.example = true')
  folder('scripts').click()
  await until(() => folder('scripts').getAttribute('aria-expanded') === 'false')
  assert.equal(folder('main.js'), undefined)

  click(w, tab('preview'))
  await until(() => query(w, 'iframe.live')?.srcdoc.includes('body{color:red}'))
  const editedFrame = query(w, 'iframe.live')
  await submit()
  finish(editedSource.replace('color:red', 'color:blue'))
  await until(() => query(w, 'iframe.live')?.srcdoc.includes('body{color:blue}'))
  assert.notEqual(query(w, 'iframe.live'), editedFrame)

  w.happyDOM.setViewport({ width: 390, height: 844 })
  click(w, '.mobileTabs button:first-child')
  await until(() => !query(w, 'iframe.live'))
  await submit()
  finish(editedSource.replace('color:red', 'color:green'))
  await until(() => !query(w, '.taskProgress'))
  assert.equal(query(w, '.mobileTabs button.on').textContent.trim(), '对话')
  assert.equal(query(w, 'iframe.live'), null)
  click(w, '.mobileTabs button:last-child')
  await until(() => query(w, 'iframe.live')?.srcdoc.includes('body{color:green}'))
})

test('a failed initial generation is restored after reload and retries in the same session', async (t) => {
  const { handler, calls, job, fail, finish } = fakeAPI({ manual: true })
  const w = studio(handler)
  t.after(() => w.happyDOM.close())
  await until(() => query(w, '.suggestions button'))
  click(w, '.suggestions button')
  await until(() => query(w, '.hero textarea').value)
  click(w, '.hero .submit')
  await until(() => job() && query(w, '.taskProgress'))
  fail('未能保存 AI 对话', [
    { type: 'activity', kind: 'command', target: 'python3 agent/worker.py', status: 'failed' },
  ])
  const reloaded = studio(handler, w.location.hash)
  t.after(() => reloaded.happyDOM.close())
  await until(() => query(reloaded, '.generationFailure'))
  assert.match(reloaded.location.hash, /^#studio\/[a-f\d]{32}$/)
  assert.match(query(reloaded, '.generationFailure').textContent, /未能保存 AI 对话/)
  click(reloaded, '.activityToggle')
  await until(() => query(reloaded, '.activityOperation')?.textContent.includes('失败'))
  assert.equal(query(reloaded, 'dialog'), null)
  assert.equal(query(reloaded, '.mini textarea').value, job().text)
  click(reloaded, '.generationFailure .primary')
  await until(
    () => calls.filter((r) => r.url === '/api/agent/jobs').length === 2 && query(reloaded, '.taskProgress'),
  )
  finish()
  await until(() => query(reloaded, 'iframe.live'))
  const attempts = calls.filter((r) => r.url === '/api/agent/jobs')
  assert.equal(attempts[1].id, '')
  assert.equal(attempts[1].session, attempts[0].session)
  assert.notEqual(attempts[1].jobId, attempts[0].jobId)
  assert.equal(attempts[1].text, attempts[0].text)
  assert.equal(reloaded.location.hash, '#studio/' + attempts[0].session)
})

test('refresh resumes the same running job and explicit stop persists across refresh', async (t) => {
  const { handler, calls, progress, job } = fakeAPI({ manual: true })
  const w = studio(handler)
  await until(() => query(w, '.suggestions button'))
  click(w, '.suggestions button')
  await until(() => query(w, '.hero textarea').value)
  click(w, '.hero .submit')
  await until(() => job() && query(w, '.taskProgress'))
  const hash = w.location.hash
  const id = job().id
  const text = job().text
  await w.happyDOM.close()
  progress([{ type: 'activity', kind: 'command', target: 'python3 agent/worker.py', status: 'running' }])
  const reloaded = studio(handler, hash)
  t.after(() => reloaded.happyDOM.close())
  await until(() => query(reloaded, '.activityOperation')?.textContent.includes('进行中'))
  assert.equal(query(reloaded, '.history .bubble').textContent, text)
  assert.equal(calls.filter((r) => r.url === '/api/agent/jobs').length, 1)
  assert.equal(
    calls.some((r) => r.url.endsWith('/cancel')),
    false,
  )
  click(reloaded, '.taskControls button')
  await until(() => query(reloaded, '.generationFailure')?.textContent.includes('已停止生成'))
  assert.equal(calls.filter((r) => r.url === '/api/agent/jobs/' + id + '/cancel').length, 1)
  const stopped = studio(handler, hash)
  t.after(() => stopped.happyDOM.close())
  await until(() => query(stopped, '.generationFailure')?.textContent.includes('已停止生成'))
  assert.equal(query(stopped, '.mini textarea').value, text)
  click(stopped, '.activityToggle')
  await until(() => query(stopped, '.activityOperation')?.textContent.includes('已停止'))
  assert.equal(query(stopped, 'iframe.live'), null)
})

test('returning home and closing the tab keep the task running', async (t) => {
  const { handler, calls, job, finish, project } = fakeAPI({ manual: true })
  const w = studio(handler)
  await until(() => query(w, '.suggestions button'))
  click(w, '.suggestions button')
  await until(() => query(w, '.hero textarea').value)
  click(w, '.hero .submit')
  await until(() => job() && query(w, '[aria-label="返回首页"]'))
  const hash = w.location.hash
  click(w, '[aria-label="返回首页"]')
  await until(() => query(w, '.generationNotice'))
  await w.happyDOM.close()
  finish()
  const reopened = studio(handler, hash)
  t.after(() => reopened.happyDOM.close())
  await until(() => query(reopened, 'iframe.live'))
  assert.equal(query(reopened, '.taskProgress'), null)
  assert.equal(project.versions.length, 1)
  assert.equal(calls.filter((r) => r.url === '/api/agent/jobs').length, 1)
  assert.equal(
    calls.some((r) => r.url.endsWith('/cancel')),
    false,
  )
})
test('retrying a lost submission response recovers the same job', async (t) => {
  const { handler, calls, project } = fakeAPI()
  let lost = false
  const w = studio(async (url, init) => {
    const response = await handler(url, init)
    if (url === '/api/agent/jobs' && !lost) {
      lost = true
      throw Error('connection dropped after submission')
    }
    return response
  })
  t.after(() => w.happyDOM.close())
  await until(() => query(w, '.suggestions button'))
  click(w, '.suggestions button')
  await until(() => query(w, '.hero textarea').value)
  click(w, '.hero .submit')
  await until(() => query(w, 'iframe.live'))
  const submissions = calls.filter((r) => r.url === '/api/agent/jobs')
  assert.equal(submissions.length, 2)
  assert.equal(submissions[0].jobId, submissions[1].jobId)
  assert.equal(project.versions.length, 1)
})

test('unavailable backend shows the connection guide without a generation control', async (t) => {
  const w = studio(async () => {
    throw Error('disconnected')
  })
  t.after(() => w.happyDOM.close())
  await until(() => query(w, '.localGuide'))
  assert.equal(query(w, '.hero textarea'), null)
})
test('write queue combines rapid changes and retains failed saves for retry', async (t) => {
  const w = browser()
  t.after(() => w.happyDOM.close())
  const p = { id: 'key', stateRev: 7, data: {} }
  let reject = true
  const calls = []
  w.fetch = async (url, opt) => {
    const req = JSON.parse(opt.body)
    calls.push(req)
    await wait(10)
    if (reject) return new Response('{"error":"保存失败"}', { status: 500 })
    return new Response(JSON.stringify({ rev: req.rev + 1 }))
  }
  const q = w.previewQueue(() => {})
  await q.push(p, { v: '1' })
  assert.ok(q.dirty())
  await assert.rejects(q.flush(p), /保存失败/)
  reject = false
  q.retry()
  q.push(p, { v: '2' })
  q.push(p, { v: '3' })
  await q.flush(p)
  assert.deepEqual(
    calls.map((c) => [c.rev, c.data.v]),
    [
      [7, '1'],
      [7, '1'],
      [8, '3'],
    ],
  )
  assert.equal(q.dirty(), false)
})
test.after(async () => lib.happyDOM.close())
test('migration keeps the old storage key and strips unrelated browser options', async (t) => {
  const old = {
    id: 'past1',
    name: '旧版待办',
    versions: [{ id: 'first', text: '一条待办', spec: { ...previewSpec('tasks'), samples: false } }],
    extra: 'do-not-export',
  }
  const w = studio(async () => {
    throw Error('offline')
  })
  t.after(() => w.happyDOM.close())
  w.localStorage.setItem('aster:v1:projects', JSON.stringify([old]))
  w.localStorage.setItem('aster:v1:past1', JSON.stringify({ 'aster-past1': '{}' }))
  w.localStorage.setItem('aster:v1:settings', 'do-not-export')
  let blob
  w.URL.createObjectURL = (b) => {
    blob = b
    return 'blob:https://aster.test/sample'
  }
  w.HTMLAnchorElement.prototype.click = () => {}
  await until(() => query(w, '.localGuide button.secondary'))
  click(w, '.localGuide button.secondary')
  const raw = await blob.text()
  const backup = JSON.parse(raw)
  assert.equal(backup.format, 'aster-v1')
  assert.doesNotMatch(raw, /do-not-export/)
  assert.equal(backup.items[0].data['aster-past1'], '{}')
  assert.match(backup.items[0].versions[0].html, /aster-past1/)
})
