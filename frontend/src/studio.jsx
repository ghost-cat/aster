import React, { useState as use, useRef, useEffect, useMemo } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Sparkles,
  BookOpen,
  X,
  Settings,
  Plus,
  RefreshCw,
  ChevronDown,
  ChevronRight,
  WandSparkles,
  Paperclip,
  SquareCheckBig,
  ShoppingBag,
  Wallet,
  Timer,
  MapPin,
  LayoutDashboard,
  PanelsTopLeft,
  LayoutGrid,
  Check,
  Send,
  Eye,
  CodeXml,
  Smartphone,
  Monitor,
  RotateCw,
  Maximize,
  Minimize,
  Download,
  Copy,
  Trash2,
  LoaderCircle,
  FileText,
  Folder,
  Menu,
  Home,
  LayoutTemplate,
  PencilLine,
  MoreHorizontal,
  Search,
  Database,
  MessagesSquare,
  CircleAlert,
  CircleCheck,
  BrainCircuit,
  Globe,
  UsersRound,
  NotebookPen,
  CalendarCheck,
  BookMarked,
  Gamepad2,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react'
import { uid, compile, sandboxDoc, thumbDoc } from './compile.js'
import { templates, previewSpec } from './catalog.js'
import { request, execute, previewQueue, server } from './api.js'
import { CodeBrowser } from './code-browser.jsx'
import { TaskActivity } from './task-activity.jsx'
import { images } from 'artwork'

const icons = {
  tasks: SquareCheckBig,
  habit: CalendarCheck,
  money: Wallet,
  travel: MapPin,
  portfolio: PanelsTopLeft,
  notes: NotebookPen,
  timer: Timer,
  store: ShoppingBag,
  books: BookMarked,
  board: LayoutDashboard,
  game: Gamepad2,
  contacts: UsersRound,
  web: Globe,
}
const ideas = [
  ['portfolio', '个人作品集', '#7771e4'],
  ['tasks', '待办清单', '#357ce1'],
  ['money', '记账助手', '#ee904c'],
  ['habit', '习惯打卡', '#19a181'],
  ['travel', '旅行计划', '#4486ed'],
  ['timer', '番茄钟', '#f57273'],
  ['board', '项目看板', '#7669e3'],
  ['notes', '灵感笔记', '#db904d'],
  ['store', '咖啡点单', '#a67038'],
  ['contacts', '客户管理', '#4185e5'],
  ['books', '阅读书架', '#469c82'],
  ['game', '翻牌游戏', '#806de0'],
]
const icon = (Icon, size = 18, props = {}) => (
  <Icon aria-hidden="true" size={size} strokeWidth={1.8} {...props} />
)
function oldBackups() {
  try {
    const items = JSON.parse(localStorage.getItem('aster:v1:projects') || '[]')
    return items.map((p) => ({ ...p, data: JSON.parse(localStorage.getItem('aster:v1:' + p.id) || '{}') }))
  } catch {
    return []
  }
}
function exportLegacy() {
  const items = oldBackups().map((p) => ({
    id: p.id,
    name: p.name,
    cover: p.cover || '',
    data: p.data,
    updated: p.updated,
    versions: p.versions.map((v) => ({
      id: v.id,
      text: v.text || '',
      summary: v.summary || '',
      restored: !!v.restored,
      spec: { title: v.spec.title, kind: 'custom' },
      html: compile(v.spec, null, p.id, v.html),
    })),
  }))
  const backup = new Blob([JSON.stringify({ format: 'aster-v1', items })], { type: 'application/json;charset=utf-8' })
  download(backup, 'Aster-backup.json')
}
function LocalGuide({ message }) {
  const legacy = oldBackups()
  return (
    <main className="localGuide" style={{ backgroundImage: 'url(' + images.sky + ')' }}>
      <section>
        <Brand />
        <h1>连接 Aster 工作区</h1>
        <p>
          {message ||
            '应用生成和项目保存需要本机服务。请打开 Docker Desktop，再从完整项目中双击「启动Aster.command」。其他系统可运行 ./asterctl start。'}
        </p>
        <a className="primary" href="http://127.0.0.1:4321/">
          打开本机工作区
        </a>
        {legacy.length > 0 && (
          <>
            <p>此浏览器里有 {legacy.length} 个旧项目，可导出作备份。</p>
            <button className="secondary" onClick={exportLegacy}>
              导出旧项目
            </button>
          </>
        )}
      </section>
    </main>
  )
}
const route = () => location.hash.slice(1) || 'home'
function go(page) {
  location.hash = page
}
function stamp(t) {
  const seconds = Math.max(0, Math.floor((Date.now() - t) / 1000))
  return seconds < 60
    ? '刚刚'
    : seconds < 3600
      ? Math.floor(seconds / 60) + ' 分钟前'
      : seconds < 86400
        ? Math.floor(seconds / 3600) + ' 小时前'
        : new Date(t).toLocaleDateString('zh-CN')
}
function download(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename.replace(/[/\\?%*:|"<>]/g, '-')
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
function Mark({ size = 36 }) {
  const id = React.useId().replace(/:/g, '')
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" className="mark">
      <defs>
        <linearGradient id={id} x2=".83" y2=".95">
          <stop stopColor="#2da6fe" />
          <stop offset=".49" stopColor="#456bf9" />
          <stop offset="1" stopColor="#623ce9" />
        </linearGradient>
      </defs>
      <path
        fill={'url(#' + id + ')'}
        d="M20.6 1.8c.5-1.8 3.2-1.5 3.4.3l.4 5.8c.4 5 3.1 8 8 9.4l5.1 1.4c1.9.5 1.7 3.2-.3 3.5l-6 .8c-5.2.7-8.9 3.6-10.6 8.5l-2.1 6.1c-.6 1.8-3.2 1.4-3.3-.5l-.5-6.2c-.4-4.9-3.1-8.1-7.8-9.3l-5.2-1.4c-1.9-.5-1.7-3.3.2-3.5l6.4-.9c5-.7 8.5-3.6 10.2-8.4z"
      />
      <path fill="#416eff" d="M32 1l1.7 4.1L38 7l-4.3 1.4L32 13l-1.5-4.6L26 7l4.5-1.9z" />
      <path
        d="M6 31C11 23 22 16 33 13"
        stroke="#fff"
        strokeWidth="2.25"
        strokeLinecap="round"
        fill="none"
        transform="rotate(-4 22 20)"
      />
    </svg>
  )
}
function Brand() {
  return (
    <button className="brand" onClick={() => go('home')} aria-label="Aster 首页">
      <Mark />
      Aster
    </button>
  )
}
function Tool({ ico, label, onClick, cls = '', size = 18, ...props }) {
  return (
    <button
      type="button"
      className={'toolbtn ' + cls}
      title={label}
      aria-label={label}
      onClick={onClick}
      {...props}
    >
      {icon(ico, size)}
    </button>
  )
}
function useOutside(ref, close) {
  useEffect(() => {
    function listener(e) {
      if (!ref.current?.contains(e.target) && !e.target.closest('.hamburger')) close()
    }
    function key(e) {
      if (e.key === 'Escape') close()
    }
    document.addEventListener('pointerdown', listener)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', listener)
      document.removeEventListener('keydown', key)
    }
  }, [close])
}
function Modal({ title, children, close, className = '' }) {
  const box = useRef()
  useEffect(() => {
    const el = box.current
    el.showModal()
    const prior = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      el.close()
      document.body.style.overflow = prior
    }
  }, [])
  return (
    <dialog
      ref={box}
      className={'modal ' + className}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === box.current) close()
      }}
    >
      <div>
        <div className="between modalhead">
          <h2>{title}</h2>
          <Tool ico={X} label="关闭" onClick={close} />
        </div>
        {children}
      </div>
    </dialog>
  )
}
function Header({ page, show }) {
  const [menu, setMenu] = use(false),
    nav = useRef()
  useOutside(nav, () => setMenu(false))
  return (
    <header className="header">
      <Brand />
      <nav className={menu ? 'open' : ''} ref={nav}>
        {[
          [Home, 'home', '首页'],
          [Folder, 'projects', '我的项目'],
          [LayoutTemplate, 'templates', '模板库'],
        ].map(([I, k, t]) => (
          <button
            key={k}
            className={page === k ? 'active' : ''}
            onClick={() => {
              go(k)
              setMenu(false)
            }}
          >
            {icon(I, 17)}
            {t}
          </button>
        ))}
      </nav>
      <section className="navtools">
        <button className="guide" onClick={() => show('guide')}>
          {icon(BookOpen, 18)}
          <span>使用指南</span>
        </button>
        <div className="divider" />
        <Tool ico={Settings} size={20} label="设置" onClick={() => show('settings')} />
        <Tool ico={Menu} label="导航" cls="hamburger" onClick={() => setMenu(!menu)} />
      </section>
    </header>
  )
}
function SettingsPanel({ config, links, update, close }) {
  const [provider, setProvider] = use(config.provider || 'openai'),
    [baseUrl, setBaseUrl] = use(config.openaiUrl || 'https://api.openai.com/v1'),
    [apiKey, setAPIKey] = use(''),
    [clearKey, setClearKey] = use(false),
    [model, setModel] = use(config.model || ''),
    [protocol, setProtocol] = use(config.protocol || 'auto'),
    [choices, list] = use([]),
    [working, waitFor] = use(''),
    [report, reportTo] = use(null)
  async function task(key, run) {
    if (working) return
    waitFor(key)
    reportTo(null)
    try {
      await run()
    } catch (e) {
      reportTo({ text: e.message, error: true })
    } finally {
      waitFor('')
    }
  }
  const hasKey = provider === 'deepseek' ? config.deepseekConfigured : config.openaiConfigured
  const options = {
    provider, model: model.trim(), protocol: provider === 'deepseek' ? 'chat' : protocol,
    ...(provider === 'openai' ? { baseUrl: baseUrl.trim() || 'https://api.openai.com/v1' } : {}),
    ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
    ...(clearKey ? { clearKey: true } : {}),
  }
  return (
    <Modal title="AI 设置" close={close} className="settingsModal">
      <form
        className="formStack settingsForm"
        onSubmit={(e) => {
          e.preventDefault()
          task('save', async () => {
            await update(options)
            close()
          })
        }}
      >
        {links.available === false && (
          <p className="settingsNotice" data-kind="error">
            {icon(CircleAlert, 16)}暂时无法连接 AI 服务。
          </p>
        )}
        <label className="settingsField">
          服务商
          <select
            value={provider}
            onChange={(e) => {
              const selected = e.target.value
              setProvider(selected)
              setAPIKey('')
              setClearKey(false)
              setModel(selected === config.provider ? config.model || '' : '')
              setProtocol(selected === config.provider ? config.protocol || 'auto' : 'auto')
              list([])
              reportTo(null)
            }}
          >
            <option value="openai">OpenAI / ChatGPT API</option>
            <option value="deepseek">DeepSeek API</option>
          </select>
        </label>
        <label className="settingsField">
          API 地址
          <input
            type="url"
            maxLength={512}
            value={provider === 'deepseek' ? 'https://api.deepseek.com' : baseUrl}
            readOnly={provider === 'deepseek'}
            onChange={(e) => setBaseUrl(e.target.value)}
          />
        </label>
        <div className="settingsCredential">
          <label className="settingsField">
            API 密钥
            <input
              type="password"
              autoComplete="new-password"
              maxLength={512}
              value={apiKey}
              placeholder={hasKey ? '已保存，留空继续使用' : '输入 API Key（sk-…）'}
              onChange={(e) => {
                setAPIKey(e.target.value)
                setClearKey(false)
              }}
            />
          </label>
          {hasKey && (
            <label className="providerKeyToggle">
              <input
                type="checkbox"
                checked={clearKey}
                onChange={(e) => {
                  setClearKey(e.target.checked)
                  if (e.target.checked) setAPIKey('')
                }}
              />
              保存时清除已存密钥
            </label>
          )}
        </div>
        <div className="settingsModels">
          <div className="settingsField">
            <label htmlFor="settings-model">文本模型</label>
            <div className="formLine">
              <input
                id="settings-model"
                placeholder={links.defaultModel || '自动选择'}
                value={model}
                onChange={(e) => setModel(e.target.value)}
                list="available"
                maxLength={128}
              />
              <datalist id="available">
                {choices.map((x) => (
                  <option key={x} value={x} />
                ))}
              </datalist>
              <button
                type="button"
                className="secondary"
                disabled={!!working}
                onClick={() =>
                  task('models', async () => {
                    const result = await execute('models', options)
                    list(result.models || [])
                    reportTo({ text: `已读取 ${(result.models || []).length} 个模型，可在模型框中选择。` })
                  })
                }
              >
                {working === 'models' ? '读取中…' : '读取模型'}
              </button>
            </div>
          </div>
          <label className="settingsField">
            接口协议
            <select value={options.protocol} disabled={provider === 'deepseek'} onChange={(e) => setProtocol(e.target.value)}>
              <option value="auto">自动识别</option>
              <option value="responses">Responses</option>
              <option value="chat">Chat Completions</option>
            </select>
          </label>
        </div>
        {report && (
          <p role="status" className="settingsNotice" data-kind={report.error ? 'error' : 'success'}>
            {icon(report.error ? CircleAlert : CircleCheck, 16)}
            <span>{report.text}</span>
          </p>
        )}
        <div className="settingsActions">
          {oldBackups().length > 0 && (
            <button type="button" className="settingsExport" onClick={exportLegacy}>
              导出旧项目备份
            </button>
          )}
          <div>
            <button
              type="button"
              className="secondary"
              disabled={!!working}
              onClick={() =>
                task('probe', async () => {
                  const r = await execute('probe', options)
                  reportTo({ text: [r.text, r.model, r.protocol, r.engine].filter(Boolean).join(' · ') })
                })
              }
            >
              {working === 'probe' ? icon(LoaderCircle, 16, { className: 'spin' }) : icon(RefreshCw, 16)}
              {working === 'probe' ? '测试中…' : '测试连接'}
            </button>
            <button type="submit" className="primary" disabled={!!working}>
              {working === 'save' ? '正在保存…' : '保存设置'}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  )
}
function Composer({
  value,
  setValue,
  generate,
  toast,
  config,
  links,
  show,
  mini = false,
  busy = false,
  inputRef,
  stop,
}) {
  const [optimizing, setOptimizing] = use(false),
    [optimized, setOptimized] = use(null),
    [picked, setPicked] = use('')
  const upload = useRef(),
    area = useRef(),
    ref = inputRef || area
  const optimizer = useRef()
  useEffect(() => () => optimizer.current?.abort(), [])
  function submit(e) {
    e?.preventDefault()
    if (busy || optimizing) return
    if (!value.trim()) {
      ref.current?.focus()
      toast('先写下你想做的应用')
      return
    }
    setPicked('')
    setOptimized(null)
    generate(value.trim())
  }
  async function optimize() {
    if (optimized != null) {
      setValue(optimized)
      setOptimized(null)
      return
    }
    if (!value.trim()) return toast('请先写下应用需求。')
    if (optimizing) return
    const ctrl = new AbortController()
    optimizer.current = ctrl
    setOptimizing(true)
    try {
      const answer = await execute('optimize', { text: value }, ctrl.signal)
      setOptimized(value)
      setValue(answer.text)
      ref.current?.focus()
    } catch (e) {
      if (!ctrl.signal.aborted) toast(e.message)
    } finally {
      setOptimizing(false)
    }
  }
  async function attach(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (file.size > 26000 || !/\.(txt|md|json|csv)$/i.test(file.name))
      return toast('请上传不超过 6000 字的 TXT、MD、JSON 或 CSV 需求文档')
    const text = await file.text().catch(() => '')
    if (!text.trim() || text.length + value.length + 1 > 6000) return toast('文档为空或合并后超过 6000 字')
    setValue((value + '\n' + text).trim())
    setPicked(file.name)
    setOptimized(null)
    ref.current?.focus()
  }
  return (
    <form onSubmit={submit} className={'composer ' + (mini ? 'mini' : '')}>
      <div className="composeInner">
        <textarea
          aria-label={mini ? '对话消息' : '应用需求'}
          ref={ref}
          value={value}
          maxLength={6000}
          readOnly={busy || optimizing}
          onChange={(e) => {
            setValue(e.target.value)
            setOptimized(null)
            setPicked('')
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) submit(e)
          }}
          placeholder={
            mini
              ? '跟 AI 对话，或描述你想创建或修改的地方…'
              : '描述你想创建的应用，例如：做一个能统计每月开销的记账本…'
          }
        />
        {picked && (
          <small className="picked">
            {icon(FileText, 14)}已载入 {picked}
          </small>
        )}
        <div className="composerbar">
          <input ref={upload} type="file" hidden accept=".txt,.md,.json,.csv" onChange={attach} />
          <Tool
            ico={mini ? Paperclip : Plus}
            size={mini ? 18 : 21}
            label="导入需求文档"
            cls="attach"
            onClick={() => upload.current.click()}
            disabled={busy || optimizing}
          />
          <button
            type="button"
            className="model"
            disabled={busy || optimizing}
            title={links.base}
            onClick={() => show('settings')}
          >
            {icon(BrainCircuit, 17, { color: '#4965ea' })}
            <span>{config.model || links.defaultModel || (links.configured ? 'AI 接口' : '配置接口')}</span>
            {icon(ChevronDown, 14)}
          </button>
          <div className="flex" />
          {!mini && (
            <button
              className="optimize"
              type="button"
              onClick={optimize}
              disabled={optimizing}
              title="优化需求"
            >
              {icon(WandSparkles, 17)}
              <span>{optimizing ? '优化中…' : optimized != null ? '撤销优化' : '优化需求'}</span>
            </button>
          )}
          {busy ? (
            <button type="button" className="stop" onClick={stop} aria-label="停止生成">
              <span />
            </button>
          ) : (
            <button
              className="primary submit"
              disabled={optimizing}
              aria-label={mini ? '发送消息' : '开始生成'}
            >
              {icon(mini ? Send : Sparkles, mini ? 17 : 18, { strokeWidth: 2 })}
              {!mini && <span>开始生成</span>}
            </button>
          )}
        </div>
      </div>
    </form>
  )
}
function HomePage({ items, props, openTemplate, manage }) {
  const value = props.draft,
    setValue = props.setDraft
  const [batch, setBatch] = use(0)
  const area = useRef()
  const choose = (kind) => {
    const t = templates.find((t) => t.kind === kind)
    setValue(t.prompt)
    area.current?.focus()
  }
  return (
    <>
      <section className="hero">
        <div className="sky" style={{ backgroundImage: 'url(' + images.sky + ')' }} />
        <Header page="home" show={props.show} />
        <div className="heroContent">
          <h1>今天，想创造什么？</h1>
          <p>只需描述你的想法，AI 智能体就能为你构建应用</p>
          <Composer {...props} inputRef={area} value={value} setValue={setValue} />
          <div className="suggestions">
            {ideas.slice(batch * 4, batch * 4 + 4).map(([kind, t, c]) => (
              <button key={kind} onClick={() => choose(kind)}>
                {icon(icons[kind], 17, { color: c, strokeWidth: 2 })}
                {t}
              </button>
            ))}
            <button className="shuffle" onClick={() => setBatch((batch + 1) % 3)}>
              {icon(RefreshCw, 15)}换一批
            </button>
          </div>
        </div>
      </section>
      <div className="library homeLibrary">
        {items.length > 0 && (
          <section className="recent">
            <ShelfHead page="projects" title="最近项目" />
            <div className="cards">
              {items.slice(0, 4).map((item) => (
                <ProjectCard key={item.id} p={item} manage={manage} />
              ))}
            </div>
          </section>
        )}
        <ShelfHead page="templates" title="精选模板" />
        <div className="cards">
          {templates.slice(0, 4).map((t) => (
            <Card key={t.kind} t={t} open={openTemplate} />
          ))}
        </div>
      </div>
    </>
  )
}
function ShelfHead({ title, page }) {
  return (
    <div className="between shelf">
      <h2>{title}</h2>
      <button onClick={() => go(page)}>查看全部 {icon(ChevronRight, 16)}</button>
    </div>
  )
}
function Thumbnail({ p, cover, source }) {
  const ref = useRef()
  const [scale, setScale] = use(0)
  const html = useMemo(() => thumbDoc(p, cover, source), [p, cover, source])
  useEffect(() => {
    if (!ref.current) return
    const el = ref.current
    function size() {
      setScale(el.clientWidth / 1000)
    }
    size()
    if (!window.ResizeObserver) return
    const observer = new ResizeObserver(size)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  if (!html)
    return (
      <div className="thumb nohtml">
        {icon(CodeXml, 36)}
        <b>{p.title}</b>
      </div>
    )
  return (
    <div className="thumb" ref={ref}>
      {scale > 0 && (
        <iframe
          loading="lazy"
          aria-hidden="true"
          tabIndex="-1"
          title={p.title + '缩略图'}
          sandbox="allow-scripts"
          srcDoc={html}
          style={{ transform: 'scale(' + scale + ')' }}
        />
      )}
    </div>
  )
}
function Card({ t, open }) {
  const p = useMemo(() => previewSpec(t.kind), [t])
  return (
    <button className="templateCard" onClick={() => open(t)}>
      <Thumbnail p={p} />
      <div className="caption">
        <h3>{t.title}</h3>
        <small>{t.category}</small>
      </div>
    </button>
  )
}
function ProjectCard({ p, manage }) {
  const ref = useRef(),
    [menu, setMenu] = use(false)
  useOutside(ref, () => setMenu(false))
  return (
    <div className="projectCard">
      <button className="templateCard" onClick={() => go('studio/' + p.id)}>
        <Thumbnail p={p.versions.at(-1).spec} cover={p.cover} source={p.versions.at(-1).html} />
        <div className="caption">
          <h3>{p.name}</h3>
          <small>{stamp(p.updated)}</small>
        </div>
      </button>
      <div className="manage" ref={ref}>
        <Tool ico={MoreHorizontal} label="项目操作" onClick={() => setMenu(!menu)} />
        {menu && (
          <div className="popover">
            <button
              onClick={() => {
                manage('rename', p)
                setMenu(false)
              }}
            >
              {icon(PencilLine, 16)}重命名
            </button>
            <button
              onClick={() => {
                manage('duplicate', p)
                setMenu(false)
              }}
            >
              {icon(Copy, 16)}复制项目
            </button>
            <button
              className="danger"
              onClick={() => {
                manage('remove', p)
                setMenu(false)
              }}
            >
              {icon(Trash2, 16)}删除
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
function LibraryPage({ page, items, openTemplate, manage, show }) {
  const library = page === 'templates'
  const [q, setQ] = use(''),
    [cat, setCat] = use('全部')
  const list = (library ? templates : items).filter(
    (t) =>
      (cat === '全部' || t.category === cat) &&
      (t.title || t.name).toLowerCase().includes(q.trim().toLowerCase()),
  )
  return (
    <div className="libpage">
      <Header page={page} show={show} />
      <section className="library">
        <div className="between libHead">
          <h1>{library ? '模板库' : '我的项目'}</h1>
          {!library && (
            <button className="primary" onClick={() => go('home')}>
              {icon(Plus)}新建项目
            </button>
          )}
        </div>
        <div className="between filters">
          {library ? (
            <div className="categories">
              {['全部', ...new Set(templates.map((t) => t.category))].map((c) => (
                <button key={c} className={cat === c ? 'on' : ''} onClick={() => setCat(c)}>
                  {c}
                </button>
              ))}
            </div>
          ) : (
            <p>项目保存在 PostgreSQL 数据库中</p>
          )}
          <label className="search">
            {icon(Search, 17)}
            <input
              type="search"
              value={q}
              placeholder={library ? '搜索模板' : '搜索项目'}
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
        </div>
        {list.length ? (
          <div className="cards">
            {list.map((t) =>
              library ? (
                <Card key={t.kind} t={t} open={openTemplate} />
              ) : (
                <ProjectCard p={t} key={t.id} manage={manage} />
              ),
            )}
          </div>
        ) : (
          <div className="empty">
            {icon(library ? LayoutGrid : Folder, 40)}
            <h3>{q ? '没有匹配的结果' : '还没有项目'}</h3>
            {!q && <p>创建第一个应用后，可以在这里继续编辑。</p>}
          </div>
        )}
      </section>
    </div>
  )
}

function WaitTime({ started }) {
  const [seconds, setSeconds] = use(0)
  useEffect(() => {
    const tick = () => setSeconds(Math.floor((Date.now() - started) / 1000))
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [started])
  return <small>已等待 {seconds} 秒</small>
}

function AgentStamp({ at }) {
  return (
    <div className="agentStamp">
      <b>Aster</b>
      <span>智能体</span>
      {at > 0 && (
        <time>{new Date(at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</time>
      )}
    </div>
  )
}

function LivePreview({ code, project, queue, stored }) {
  const frame = useRef(null)
  const [error, setError] = use(null)
  const { token, html } = useMemo(() => {
    const token = uid()
    return { token, html: sandboxDoc(code, queue.data(project), token) }
  }, [code])
  useEffect(() => {
    function listen(e) {
      if (!frame.current || e.source !== frame.current.contentWindow || e.data?.token !== token) return
      if (e.data.type === 'aster-state' && e.data.values && typeof e.data.values === 'object')
        stored(project.id, e.data.values)
      if (e.data.type === 'aster-error') {
        const message = String(e.data.message || '页面脚本出现异常').slice(0, 100)
        setError({ token, message })
      }
    }
    window.addEventListener('message', listen)
    return () => window.removeEventListener('message', listen)
  }, [token, project.id, stored])
  return (
    <>
      <iframe
        className="live"
        key={token}
        title="应用实时预览"
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        srcDoc={html}
        ref={frame}
      />
      {error?.token === token && (
        <div className="previewError">
          {icon(CircleAlert)}
          {error.message}
          <Tool ico={X} label="关闭提示" onClick={() => setError(null)} />
        </div>
      )}
    </>
  )
}

function Workspace({ p, chats, job, failure, props, manage, stored }) {
  const latest = p.versions.at(-1)
  const turns = [
    ...p.versions.map((version, index) => ({ version, index, at: version.created || 0 })),
    ...chats.map((chat) => ({ chat, at: chat.started })),
  ].sort((a, b) => a.at - b.at)
  const [tab, setTab] = use('preview'),
    [device, setDevice] = use('desktop'),
    [full, setFull] = use(false),
    [collapsed, setCollapsed] = use(false)
  const [mobile, setMobile] = use(job || failure || !latest ? 'chat' : 'preview'),
    [narrow, setNarrow] = use(() => window.matchMedia('(max-width: 780px)').matches),
    [value, setValue] = use(failure?.text || ''),
    [refresh, reload] = use(0)
  const [exporting, setExporting] = use(false),
    [sourceDirty, setSourceDirty] = use(false)
  const history = useRef(),
    area = useRef(),
    followHistory = useRef(true)
  const busy = !!job
  const stageVisible = !narrow || mobile === 'preview'
  const code = useMemo(() => (latest ? compile(latest.spec, p.cover, p.id, latest.html) : ''), [p.id, latest, p.cover])
  useEffect(() => {
    const media = window.matchMedia('(max-width: 780px)')
    const sync = () => setNarrow(media.matches)
    sync()
    media.addEventListener('change', sync)
    return () => media.removeEventListener('change', sync)
  }, [])
  useEffect(() => {
    if (followHistory.current && history.current) history.current.scrollTop = history.current.scrollHeight
  }, [p.versions.length, chats.length, job?.steps, failure, mobile, collapsed, full])
  useEffect(() => {
    if (failure) setValue(failure.text)
  }, [failure?.id])
  useEffect(() => {
    const esc = (e) => {
      if (e.key === 'Escape') setFull(false)
    }
    document.addEventListener('keydown', esc)
    return () => document.removeEventListener('keydown', esc)
  }, [])
  const modify = (text) => {
    if (sourceDirty) return props.toast('请先保存或放弃代码改动。')
    followHistory.current = true
    props.generate(text, latest ? p : null, { session: p.id, conversation: true }).then((ok) => {
      if (ok) setValue('')
    })
  }
  async function exportSources() {
    setExporting(true)
    try {
      const response = await server(`projects/${p.id}/archive?version=${latest.id}`)
      download(await response.blob(), p.name + '.zip')
    } catch (e) {
      props.toast(e.message)
    } finally {
      setExporting(false)
    }
  }
  function leaveProject(page) {
    if (!sourceDirty || window.confirm('代码改动还未保存。要放弃改动并离开这个项目吗？')) go(page)
  }
  const hints = latest?.html || latest?.spec?.raw
    ? ['优化手机端排版', '换成深色模式']
    : latest?.spec?.kind === 'timer'
      ? ['专注改为 30 分钟', '加个待办清单']
      : ['tasks', 'contacts', 'notes', 'registry', 'money', 'habit', 'board', 'books', 'inventory'].includes(
            latest?.spec?.kind,
          )
        ? [
            latest?.spec.dark ? '切换浅色模式' : '换成深色模式',
            latest?.spec.search ? '加一个备注字段' : '加上搜索框',
          ]
        : ['换成蓝色主题', '添加笔记功能']
  return (
    <div className={'studio ' + (full ? 'full ' : '') + (collapsed ? 'collapsed ' : '') + 'mobile-' + mobile}>
      <div className="studiohead">
        <button className="back" aria-label="返回首页" onClick={() => leaveProject('home')}>
          <Mark size={28} />
          {icon(ChevronRight, 17)}
        </button>
        <button className="projname" onClick={() => manage('rename', p)} disabled={busy || !latest}>
          {p.name}
          {icon(PencilLine, 14)}
        </button>
        {latest && (
          <span className="autosave" title={props.status}>
            {props.status === '正在保存'
              ? icon(LoaderCircle, 14, { className: 'spin' })
              : icon(props.status === '已保存到数据库' ? CircleCheck : CircleAlert, 15)}
            {props.status}
          </span>
        )}
        <div className="flex" />
        <Tool ico={Settings} label="生成设置" onClick={() => props.show('settings')} disabled={busy} />
        <button className="secondary deskProjects" onClick={() => leaveProject('projects')}>
          {icon(Folder, 16)}我的项目
        </button>
        <button
          disabled={!latest || busy || exporting}
          className="primary export"
          type="button"
          title="导出源码 ZIP"
          aria-label={exporting ? '正在导出源码 ZIP' : '导出源码 ZIP'}
          onClick={exportSources}
        >
          {icon(Download, 17)}
          <span>{exporting ? '正在导出…' : '导出 ZIP'}</span>
        </button>
      </div>
      <div className="mobileTabs">
        <button className={mobile === 'chat' ? 'on' : ''} onClick={() => setMobile('chat')}>
          对话
        </button>
        <button className={mobile === 'preview' ? 'on' : ''} onClick={() => setMobile('preview')}>
          预览与代码
        </button>
      </div>
      <div className="workarea">
        <aside className="chat">
          <div className="between agenttitle">
            <b>
              <Mark size={23} />
              Aster 智能体
            </b>
            <Tool ico={PanelLeftClose} label="收起对话" cls="fold" onClick={() => setCollapsed(true)} />
          </div>
          <div
            className="history"
            ref={history}
            onScroll={({ currentTarget: el }) => {
              if (el.clientHeight)
                followHistory.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
            }}
          >
            {turns.map(({ version: v, index, chat }) => {
              if (chat) {
                return (
                  <div className="turn" key={chat.id}>
                    <div className="bubble">{chat.text}</div>
                    <div className="response">
                      <Mark size={21} />
                      <div>
                        <AgentStamp at={chat.started} />
                        <p className="chatReply">{chat.reply}</p>
                      </div>
                    </div>
                  </div>
                )
              }
              if (v.restored) return null
              if (v.spec.source === 'template' || v.spec.source === 'manual') {
                const template = v.spec.source === 'template'
                return (
                  <div className="turn" key={v.id}>
                    <div className="response">
                      {icon(template ? LayoutTemplate : CodeXml, 21)}
                      <div>
                        <b>{template ? '已打开模板' : '已保存代码'}</b>
                        {template && v === latest && <p>右侧可以直接试用。想调整界面或功能，在下方告诉 AI。</p>}
                        {!template && <p>{v.summary}</p>}
                      </div>
                    </div>
                  </div>
                )
              }
              return (
                <div className="turn" key={v.id}>
                  <div className="bubble">{v.text}</div>
                  <div className="response">
                    <Mark size={21} />
                    <div>
                      <AgentStamp at={v.created} />
                      <TaskActivity steps={v.activity} />
                      <b>{index === 0 ? '已生成应用' : '已完成修改'}</b>
                      <p>{v.summary}</p>
                      {v.spec.model && (
                        <small className="modelReceipt">
                          {v.spec.model} · {v.spec.protocol}
                        </small>
                      )}
                    </div>
                  </div>
                </div>
              )
            })}
            {job && (
              <div className="turn" key={job.started}>
                <div className="bubble">{job.text}</div>
                <div className="response">
                  <Mark size={21} />
                  <div className="taskProgress">
                    <AgentStamp at={job.started} />
                    <TaskActivity steps={job.steps} current={job.phase} outcome="running" />
                    <div className="between taskControls">
                      <WaitTime started={job.started} />
                      <button
                        className="secondary"
                        onClick={props.stop}
                        disabled={job.status === 'cancelling'}
                      >
                        {job.status === 'cancelling' ? '正在停止' : '停止生成'}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}
            {failure && !busy && (
              <div className="turn">
                <div className="bubble">{failure.text}</div>
                <div className="response">
                  <Mark size={21} />
                  <div>
                    <AgentStamp at={failure.started} />
                    <TaskActivity steps={failure.steps} outcome={failure.cancelled ? 'stopped' : 'failed'} />
                    <div className="generationFailure">
                      <div role={failure.cancelled ? 'status' : 'alert'}>
                        <b>{failure.cancelled ? '已停止生成' : '本次生成未完成'}</b>
                        {failure.message && <p>{failure.message}</p>}
                      </div>
                      <div className="generationFailureActions">
                        <button className="secondary" onClick={() => area.current?.focus()}>
                          编辑需求
                        </button>
                        {!failure.cancelled && (
                          <button className="secondary" onClick={() => props.show('settings')}>
                            接口设置
                          </button>
                        )}
                        <button className="primary" onClick={() => modify(value.trim() || failure.text)}>
                          重试生成
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
          <div className="followup">
            {latest && !busy && (
              <div className="hints">
                {hints.map((t) => (
                  <button
                    key={t}
                    onClick={() => {
                      setValue(t)
                      area.current?.focus()
                    }}
                  >
                    {t}
                  </button>
                ))}
              </div>
            )}
            <Composer
              {...props}
              mini
              value={value}
              setValue={setValue}
              inputRef={area}
              generate={modify}
              busy={busy}
            />
          </div>
        </aside>
        <section className="stage">
          <div className="stagebar">
            {collapsed && !full && (
              <Tool ico={PanelLeftOpen} label="展开对话" cls="fold" onClick={() => setCollapsed(false)} />
            )}
            <div className="switch">
              <button className={tab === 'preview' ? 'on' : ''} onClick={() => setTab('preview')}>
                {icon(Eye, 16)}预览
              </button>
              <button className={tab === 'code' ? 'on' : ''} disabled={!code} onClick={() => setTab('code')}>
                {icon(CodeXml, 16)}代码
              </button>
            </div>
            <div className="flex" />
            {tab === 'preview' && (
              <>
                <div className="devices">
                  <Tool
                    ico={Monitor}
                    label="电脑预览"
                    cls={device === 'desktop' ? 'on' : ''}
                    onClick={() => setDevice('desktop')}
                  />
                  <Tool
                    ico={Smartphone}
                    label="手机预览"
                    cls={device === 'phone' ? 'on' : ''}
                    onClick={() => setDevice('phone')}
                  />
                </div>
                <div className="divider devices" />
                <Tool ico={RotateCw} label="刷新预览" disabled={!code} onClick={() => reload((n) => n + 1)} />
              </>
            )}
            <Tool
              ico={full ? Minimize : Maximize}
              label={full ? '退出全屏' : '全屏预览'}
              onClick={() => setFull(!full)}
            />
          </div>
          <div className={'stagebody ' + device}>
            {stageVisible &&
              tab === 'preview' &&
              (code ? (
                <LivePreview key={refresh} code={code} project={p} queue={props.queue} stored={stored} />
              ) : (
                <p className="previewEmpty">应用生成后可在这里预览。</p>
              ))}
            {code && (
              <CodeBrowser
                active={stageVisible && tab === 'code'}
                toast={props.toast}
                project={p.id}
                version={latest.id}
                locked={busy}
                onDirtyChange={setSourceDirty}
                onSave={(path, content) => props.saveSource(p, latest.id, path, content)}
              />
            )}
          </div>
        </section>
      </div>
    </div>
  )
}

function Confirm({ request, close, apply }) {
  const { op, p } = request
  const [name, setName] = use(p.name)
  return (
    <Modal title={op === 'rename' ? '重命名项目' : '删除项目'} close={close}>
      <form
        className="formStack"
        onSubmit={(e) => {
          e.preventDefault()
          apply(request, name.trim())
        }}
      >
        {op === 'rename' ? (
          <input
            aria-label="项目名称"
            autoFocus
            required
            maxLength={50}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        ) : (
          <p>确定删除「{p.name}」及所有版本和预览数据吗？删除后无法恢复。</p>
        )}
        <div className="footActions">
          <button className="secondary" type="button" onClick={close}>
            取消
          </button>
          <button disabled={!name.trim()} className={op === 'rename' ? 'primary' : 'deleteBtn'}>
            {op === 'rename' ? '保存' : '确认删除'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

const activeJob = (job) => ['queued', 'running', 'cancelling'].includes(job?.status)
const jobPhase = (job) =>
  job.status === 'cancelling'
    ? '正在停止任务'
    : job.steps.findLast((step) => step.type === 'phase')?.message || '正在生成'
const newJobId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('')

function Studio() {
  const [page, navigate] = use(route)
  const [items, setItems] = use([])
  const [config, setConfig] = use({ model: '', protocol: 'auto' })
  const [draft, changeDraft] = use('')
  const [modal, show] = use(null),
    [jobs, setJobs] = use({}),
    [chats, setChats] = use([]),
    [notice, setNotice] = use(''),
    [dismissedJobs, dismissJob] = use([])
  const [links, setLinks] = use(null),
    [offline, setOffline] = use('')
  const [status, setStatus] = use('已保存到数据库')
  const queue = useMemo(() => previewQueue(setStatus), [])
  const timer = useRef(),
    submitting = useRef(false),
    openingTemplate = useRef(false),
    draftTimer = useRef(),
    draftWrites = useRef(Promise.resolve())
  const toast = (t) => {
    clearTimeout(timer.current)
    setNotice(t)
    timer.current = setTimeout(() => setNotice(''), 4500)
  }
  const close = () => show(null)
  function setDraft(text) {
    changeDraft(text)
    clearTimeout(draftTimer.current)
    draftTimer.current = setTimeout(() => persistDraft(text), 300)
  }
  function persistDraft(text) {
    draftWrites.current = draftWrites.current
      .then(() => request('draft', { text }))
      .catch(() => toast('草稿暂未保存，请检查后端连接。'))
    return draftWrites.current
  }
  async function setup() {
    const db = await request('workspace')
    setItems(db.items)
    setJobs(Object.fromEntries((db.jobs || []).map((job) => [job.projectId, job])))
    acceptChats(db.chats)
    setLinks(db.service)
    setConfig(db.settings)
    changeDraft(db.settings.draft || '')
  }
  async function update(options) {
    const saved = await request('settings', options)
    setConfig(saved)
    setLinks((current) => ({ ...current, base: saved.baseUrl, configured: Boolean(saved[saved.provider + 'Configured']) }))
    toast('已保存接口设置')
  }
  useEffect(() => {
    if (location.protocol !== 'file:')
      setup().catch(() =>
        setOffline('暂时无法连接数据库，请检查 Go 服务是否已启动，随后重新打开本机工作区。'),
      )
    const onNav = () => {
      const next = route()
      navigate(next)
      show(null)
      window.scrollTo(0, 0)
    }
    function leave(e) {
      if (queue.dirty()) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    window.addEventListener('hashchange', onNav)
    window.addEventListener('beforeunload', leave)
    return () => {
      window.removeEventListener('hashchange', onNav)
      window.removeEventListener('beforeunload', leave)
    }
  }, [])
  const pendingJobs = Object.values(jobs).filter(activeJob)
  const pollIDs = pendingJobs
    .map(({ id }) => id)
    .sort()
    .join(',')
  useEffect(() => {
    if (!pollIDs) return
    const pollInterval = 3000
    let stopped = false
    let next = 0
    async function poll() {
      const results = await Promise.allSettled(pollIDs.split(',').map((id) => request(`agent/jobs/${id}`)))
      if (stopped) return
      for (const [index, result] of results.entries()) {
        if (result.status === 'fulfilled') receive(result.value)
        else if (result.reason.status === 404) {
          const id = pollIDs.split(',')[index]
          setJobs((old) => Object.fromEntries(Object.entries(old).filter(([, job]) => job.id !== id)))
        }
      }
      next = setTimeout(poll, pollInterval)
    }
    next = setTimeout(poll, pollInterval)
    return () => {
      stopped = true
      clearTimeout(next)
    }
  }, [pollIDs])
  if (location.protocol === 'file:' || offline) return <LocalGuide message={offline} />
  if (!links)
    return (
      <div className="loadingDb">
        <Mark />
        正在打开工作区…
      </div>
    )
  const pageProjectID = page.startsWith('studio/') ? page.slice('studio/'.length) : ''
  const projectChats = chats.filter((chat) => chat.projectId === pageProjectID)
  const selectedJob = jobs[pageProjectID]
  const visibleJob = activeJob(selectedJob) ? { ...selectedJob, phase: jobPhase(selectedJob) } : null
  const visibleFailure = ['failed', 'cancelled'].includes(selectedJob?.status)
    ? {
        ...selectedJob,
        cancelled: selectedJob.status === 'cancelled',
        steps: selectedJob.steps.map((step) =>
          step.status === 'running' ? { ...step, status: 'stopped' } : step,
        ),
      }
    : null
  const current =
    items.find((p) => p.id === pageProjectID) ||
    ((selectedJob?.draft && (visibleJob || visibleFailure)) || projectChats.length
      ? {
          id: pageProjectID,
          name: visibleJob && !selectedJob.conversation ? '正在构建应用' : '应用草稿',
          versions: [],
          data: {},
          stateRev: 0,
        }
      : null)
  const background =
    pendingJobs.find((j) => j.projectId !== pageProjectID) ||
    Object.values(jobs).find(
      (j) =>
        ['failed', 'cancelled'].includes(j.status) &&
        j.projectId !== pageProjectID &&
        !dismissedJobs.includes(j.id),
    )
  function accept(p) {
    setItems((old) => {
      const known = old.find((item) => item.id === p.id)
      return known?.rev > p.rev ? old : [p, ...old.filter((x) => x.id !== p.id)]
    })
  }
  function track(job) {
    setJobs((old) => {
      const known = old[job.projectId]
      if (known?.id === job.id ? known.revision >= job.revision : known?.started > job.started) return old
      return { ...old, [job.projectId]: job }
    })
  }
  function acceptChats(incoming = []) {
    if (incoming.length) {
      setChats((old) => [...new Map([...old, ...incoming].map((chat) => [chat.id, chat])).values()])
    }
  }
  function receive({ job, project }) {
    track(job)
    if (job.draft && job.status === 'succeeded') changeDraft((old) => (old === job.text ? '' : old))
    if (job.reply) acceptChats([job])
    if (project) {
      accept(project)
      if (route() !== 'studio/' + job.projectId) toast('AI 已完成，结果已保存到「我的项目」。')
    }
  }
  function stored(id, data) {
    if (current?.id === id) queue.push(current, data)
  }
  async function mutate(p, action, extra = {}) {
    try {
      await queue.flush(p)
      const res = await request('projects', { action, id: p.id, rev: p.rev, ...extra })
      if (action === 'remove') {
        queue.forget(p.id)
        setJobs((old) => Object.fromEntries(Object.entries(old).filter(([id]) => id !== p.id)))
        setChats((old) => old.filter((chat) => chat.projectId !== p.id))
        setItems((old) => old.filter((x) => x.id !== p.id))
      } else accept(res)
      return true
    } catch (e) {
      show(null)
      toast(e.message)
      return false
    }
  }
  function manage(op, p) {
    if (op === 'duplicate')
      mutate(p, op).then((ok) => {
        if (ok) toast('已复制项目和数据')
      })
    else show({ op, p })
  }
  async function apply({ op, p }, name) {
    if (await mutate(p, op, { name })) close()
  }
  async function saveSource(p, version, path, content) {
    await queue.flush(p)
    accept(await request(`projects/${p.id}/file`, { rev: p.rev, version, path, content }))
  }
  async function stop(job) {
    try {
      const changed = await request(`agent/jobs/${job.id}/cancel`, {})
      if (changed.status === 'succeeded') receive(await request(`agent/jobs/${job.id}`))
      else track(changed)
    } catch (err) {
      toast(err.message)
    }
  }
  async function generate(text, prior = null, { session = '', conversation = false } = {}) {
    if (submitting.current || activeJob(jobs[prior?.id || session])) return false
    if (!links.configured && links.available !== false) {
      show('settings')
      return false
    }
    const from = route()
    const id = prior?.id || session || newJobId()
    const body = {
      text,
      jobId: newJobId(),
      id: prior?.id || '',
      rev: prior?.rev || 0,
      ...(conversation ? { conversation } : {}),
      ...(prior ? {} : { session: id }),
    }
    submitting.current = true
    try {
      if (prior) await queue.flush(prior)
      else {
        clearTimeout(draftTimer.current)
        await draftWrites.current
      }
      let submitted
      try {
        submitted = await request('agent/jobs', body)
      } catch (err) {
        if (err.status) throw err
        submitted = await request('agent/jobs', body)
      }
      track(submitted)
      if (!prior && !session && route() === from) go('studio/' + submitted.projectId)
      if (!prior) changeDraft(text)
      close()
      if (submitted.status === 'succeeded') receive(await request(`agent/jobs/${submitted.id}`))
      return true
    } catch (err) {
      if (err.status === 409) {
        const fresh = await request('workspace').catch(() => null)
        if (fresh) {
          for (const job of fresh.jobs || []) track(job)
          for (const item of fresh.items) accept(item)
          acceptChats(fresh.chats)
        }
      }
      toast(err.message)
      return false
    } finally {
      submitting.current = false
    }
  }
  const props = { generate, toast, config, show, links, status, queue, draft, setDraft, saveSource }
  async function openTemplate(t) {
    if (openingTemplate.current) return
    openingTemplate.current = true
    const from = route()
    try {
      const html = compile(previewSpec(t.kind), undefined, uid())
      const project = await request('projects', { action: 'template', name: t.title, html })
      accept(project)
      if (route() === from) go('studio/' + project.id)
      else toast('模板已保存，可以在「我的项目」打开。')
    } catch (e) {
      toast(e.message)
    } finally {
      openingTemplate.current = false
    }
  }
  return (
    <>
      {page.startsWith('studio/') && current ? (
        <Workspace
          key={current.id}
          p={current}
          chats={projectChats}
          job={visibleJob}
          failure={visibleFailure}
          props={{ ...props, stop: () => stop(visibleJob) }}
          manage={manage}
          stored={stored}
        />
      ) : ['projects', 'templates'].includes(page) ? (
        <LibraryPage key={page} {...{ page, items, manage, show, openTemplate }} />
      ) : (
        <HomePage {...{ items, props, openTemplate, manage }} />
      )}
      {background && (
        <div className="generationNotice" aria-label="后台生成进度">
          <span>{activeJob(background) ? jobPhase(background) : '有生成任务未完成'}</span>
          {activeJob(background) && <WaitTime started={background.started} />}
          <button className="secondary" onClick={() => go('studio/' + background.projectId)}>
            查看任务
          </button>
          {activeJob(background) ? (
            <button
              className="secondary"
              disabled={background.status === 'cancelling'}
              onClick={() => stop(background)}
            >
              停止生成
            </button>
          ) : (
            <button className="secondary" onClick={() => dismissJob((old) => [...old, background.id])}>
              关闭
            </button>
          )}
        </div>
      )}
      {modal === 'guide' && (
        <Modal title="使用指南" close={close}>
          <div className="guideContent">
            {[
              [
                BrainCircuit,
                '检查接口',
                '打开设置，测试本机 AI 接口能否返回文本。模型列表不可用时，可填写服务支持的模型名称。',
              ],
              [LayoutTemplate, '创建应用', '写下需求让 AI 生成，或打开模板直接预览。打开模板时不会调用 AI。'],
              [
                MessagesSquare,
                '边用边修改',
                '在右侧试用，在左侧继续提需求。修改时会将当前代码和新需求提交给同一接口。',
              ],
              [
                Database,
                '保存与导出',
                '工作区会保存网页源码、对话和预览数据。导出 ZIP 会保留源码文件的目录结构。',
              ],
            ].map(([I, t, d]) => (
              <div key={t}>
                {icon(I, 20)}
                <div>
                  <b>{t}</b>
                  <p>{d}</p>
                </div>
              </div>
            ))}
          </div>
          <div className="footActions">
            <button className="primary" onClick={close}>
              知道了
            </button>
          </div>
        </Modal>
      )}
      {modal === 'settings' && <SettingsPanel {...{ config, close, links, update }} />}
      {modal?.op && <Confirm request={modal} {...{ close, apply }} />}
      {!['正在保存', '已保存到数据库'].includes(status) && (
        <div role="alert" className="saveError">
          {status}
          <button onClick={queue.retry}>重试保存</button>
        </div>
      )}
      {notice && (
        <div className="toast" role="status">
          {notice}
        </div>
      )}
    </>
  )
}
createRoot(document.getElementById('root')).render(<Studio />)
