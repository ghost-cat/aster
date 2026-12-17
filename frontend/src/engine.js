// Aster browser app runtime. The compiler only includes requested features.
function run(spec, artwork, storageKey) {
  const $ = (s) => document.querySelector(s),
    esc = (s) =>
      String(s ?? '').replace(
        /[&<>"']/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
      )
  const pad = (n) => String(n).padStart(2, '0')
  const date = (offset = 0) => {
    const d = new Date()
    d.setDate(d.getDate() + offset)
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
  }
  const today = date(),
    root = $('main')
  const data = JSON.parse(localStorage.getItem(storageKey) || '{}')
  const save = () => localStorage.setItem(storageKey, JSON.stringify(data))
  const button = (label, act, cls = '', value = '', title = '') =>
    `<button type="button" data-act="${act}" data-value="${esc(value)}" class="${cls}" ${title ? 'aria-label="' + esc(title) + '" title="' + esc(title) + '"' : ''}>${label}</button>`
  const field = (name, attrs = '', v = '') => `<input name="${esc(name)}" ${attrs} value="${esc(v)}">`
  const cash = (n) =>
    Number(n).toLocaleString('zh-CN', { maximumFractionDigits: 2, minimumFractionDigits: 2 })
  const select = (name, opts, v) =>
    `<select name="${esc(name)}">${opts.map((o) => `<option ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`
  const none = () => '<div class="none">这里还没有记录</div>'
  const summary = (name, value) =>
    `<div class="summary"><small>${esc(name)}</small><b>${esc(value)}</b></div>`
  let active = 0,
    p,
    kind,
    state,
    records,
    fields,
    title,
    filter = '全部',
    query = '',
    tick,
    editing,
    current,
    dialogAction
  const actions = {}
  const store = (name, handler) => (actions[name] = handler)
  const setTab = (i) => {
    active = +i
    p = spec[active]
    kind = p.kind
    title = esc(p.title)
    fields = p.fields
    filter = '全部'
    query = ''
    current = undefined
    document.body.className = kind + (p.dark ? ' dark' : '') + (p.round ? ' square' : '')
    document.documentElement.style.setProperty('--color', p.theme)
    document.documentElement.style.setProperty('--art', artwork ? 'url("' + artwork + '")' : 'none')
    state = data[kind] ||= {}
    if (!state.rows) {
      let rows = p.samples
        ? {
            money: [
              ['项目收入', 12500, '收入', '工资', date(-2)],
              ['周末采购', 386, '支出', '购物', today],
              ['地铁通勤', 32, '支出', '交通', today],
              ['咖啡和早餐', 42, '支出', '餐饮', date(-1)],
              ['保险费', 920, '支出', '其他', date(-3)],
              ['房屋租金', 3200, '支出', '住房', date(-4)],
              ...[
                [8700, 5400],
                [11800, 7800],
                [7450, 5000],
                [15500, 9700],
                [9200, 7600],
                [12500, 6100],
              ].flatMap(([income, spent], i) => {
                const d = new Date()
                d.setDate(1)
                d.setMonth(d.getMonth() - i - 1)
                const m = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-01'
                return [
                  ['工资', income, '收入', '工资', m],
                  ['生活支出', spent, '支出', ['住房', '餐饮', '购物'][i % 3], m],
                ]
              }),
            ],
            board: [
              ['整理产品需求', '林夕', '待处理'],
              ['制作设计稿', '周舟', '进行中'],
              ['准备项目演示', '陈安', '待处理'],
              ['完成用户访谈', '夏天', '已完成'],
            ],
            habit: [['早起一杯水'], ['运动 20 分钟'], ['阅读 30 分钟']],
            notes: [
              ['周末灵感', '趁日光正好，带上相机去海边走走。', '生活'],
              ['最近想做的事', '整理书架，学习新食谱。', '计划'],
            ],
            travel: p.city
              ? [
                  [p.city + ' · 抵达', today, '09:00'],
                  ['探索当地街区', today, '14:00'],
                ]
              : [
                  ['多洛米蒂山徒步', today, '08:30'],
                  ['山间木屋午餐', today, '12:00'],
                  ['布莱埃斯湖', date(1), '09:00'],
                ],
            portfolio: [
              ['Between Peaks', '在群山之间记录光的变化。', '摄影'],
              ['Afterglow', '一组关于黄昏的色彩练习。', '插画'],
            ],
            tasks: [['整理今天的计划'], ['回复客户邮件'], ['预订周末行程']],
            books: [
              ['小王子', '圣埃克苏佩里', '在读', ''],
              ['飞鸟集', '泰戈尔', '想读', ''],
            ],
            contacts: [
              ['林晓', '轻舟设计', 'lin@example.com', '跟进中'],
              ['陈晨', '旷野工作室', 'chen@example.com', '待联系'],
            ],
            weather: [
              [p.city || '深圳', 26, '晴', today],
              ['上海', 21, '多云', today],
              ['北京', 15, '小雨', today],
            ],
          }[kind] || []
        : []
      if (['contacts', 'books'].includes(kind) && !['客户名称', '书名'].includes(fields[0])) rows = []
      if (p.items?.length && ['tasks', 'habit', 'board'].includes(kind)) rows = p.items.map((v) => [v])
      state.rows = rows.map((a, i) => ({
        id: i + 1,
        values: Object.fromEntries(p.baseFields.map((f, j) => [f, a[j] ?? ''])),
        done: kind === 'tasks' && i === 2 && !p.items,
        days: [],
      }))
    }
    records = state.rows
    render()
  }
  const paint = () => {
    save()
    render()
  }
  const tabs = (opts) =>
    `<div class="tabs">${opts.map((t) => button(esc(t), 'filter', t === filter ? 'chosen' : '', t)).join('')}</div>`
  const search = () =>
    p.search ? field('search', 'type="search" placeholder="搜索记录" aria-label="搜索记录"', query) : ''
  const open = (name, body, label, handler) => {
    const d = $('dialog')
    d.innerHTML = `<form id="edit"><div class="row"><h2>${esc(name)}</h2>${button('×', 'close', 'bare bigx', '', '关闭')}</div>${body}<div class="row end">${button('取消', 'close', 'quiet')}<button class="primary" type="submit">${esc(label)}</button></div></form>`
    dialogAction = handler
    d.showModal()
    d.querySelector('input,textarea,select')?.focus()
  }
  const choices = {
    类型: ['支出', '收入'],
    优先级: ['中', '高', '低'],
    阶段: ['待处理', '进行中', '已完成'],
    跟进阶段: ['待联系', '跟进中', '已成交', '暂缓'],
    阅读状态: ['想读', '在读', '读完'],
    状态: ['待处理', '进行中', '已完成'],
    评分: ['5', '4', '3', '2', '1'],
  }
  const rowId = (id) => records.find((r) => r.id === Number(id))
  const visible = () =>
    records.filter((r) => {
      const vals = r.values
      const match = !query || Object.values(vals).join(' ').toLowerCase().includes(query.trim().toLowerCase())
      if (!match) return false
      if (filter === '全部') return true
      if (kind === 'tasks') return filter === '已完成' ? r.done : !r.done
      return Object.values(vals).includes(filter)
    })
  const openEdit = (id = '', prefill = {}) => {
    editing = id ? rowId(id) : null
    const vals = editing ? editing.values : prefill
    const inputs = fields
      .map((f, i) => {
        const opts =
          f === '分类'
            ? p.categories || (kind === 'money' ? ['餐饮', '交通', '购物', '住房', '工资', '其他'] : null)
            : choices[f]
        const type = /日期|生日/.test(f)
          ? 'date'
          : /时间/.test(f)
            ? 'time'
            : /金额|数量|单价|价格|气温|成本|奶量|饮水量|毫升|年龄|体重|身高|分数|时长/.test(f)
              ? 'number'
              : /邮箱/.test(f)
                ? 'email'
                : 'text'
        const required =
          i === 0 || (kind === 'money' && f === '金额') || (kind === 'booking' && /时间|日期/.test(f))
        const val = vals[f] ?? (type === 'date' ? today : '')
        const attr = `type="${type}" ${required ? 'required' : ''} ${type === 'number' ? 'step="any" ' + (f === '气温' ? '' : f === '金额' ? 'min="0.01"' : 'min="0"') : ''} maxlength="180"`
        const input = opts
          ? select(f, opts, val)
          : /内容|留言|备注|笔记|简介/.test(f)
            ? `<textarea name="${esc(f)}" rows="3" maxlength="4000" ${f === '留言' ? 'required' : ''}>${esc(val)}</textarea>`
            : field(f, attr, val)
        return `<label>${esc(f)}${required ? ' *' : ''}${input}</label>`
      })
      .join('')
    open(
      editing ? '编辑' + p.unit : kind === 'money' ? '记一笔' : '添加' + p.unit,
      inputs,
      '保存',
      (form) => {
        if (!String(form[fields[0]] || '').trim()) {
          flash('请填写' + fields[0])
          return false
        }
        if (form.数量 && form.单价 && fields.includes('金额') && !form.金额)
          form.金额 = (Number(form.数量) * Number(form.单价)).toFixed(2)
        if (editing) editing.values = { ...editing.values, ...form }
        else records.unshift({ id: Date.now(), values: form, done: false, days: [] })
        filter = '全部'
        query = ''
        paint()
        flash('已保存')
      },
    )
  }
  const operate = (r) =>
    `<div class="ops">${button('编辑', 'edit', 'bare', r.id)}${button('删除', 'delete', 'bare red', r.id)}</div>`
  const check = (r) =>
    button(
      r.done ? '✓' : '',
      'check',
      'check ' + (r.done ? 'checked' : ''),
      r.id,
      r.done ? '标为未完成' : '标为已完成',
    )
  const extras = (r, skip = 1) =>
    fields
      .slice(skip)
      .map((f) => (r.values[f] ? `<small class="tag">${esc(f)} · ${esc(r.values[f])}</small>` : ''))
      .join('')
  const list = (rows) =>
    rows
      .map(
        (r) =>
          `<div class="row line">${['tasks', 'travel'].includes(kind) ? check(r) : ''}<div class="grow"><b class="${r.done ? 'done' : ''}">${esc(r.values[fields[0]])}</b><div class="chips">${extras(r)}</div></div>${operate(r)}</div>`,
      )
      .join('') || none()
  const plus = (label = '添加' + p.unit) => button('＋ ' + esc(label), 'new', 'primary')
  const top = (add = true) =>
    `<div class="row head"><div><h1>${title}</h1>${p.intro ? '<p>' + esc(p.intro) + '</p>' : ''}</div>${add ? plus() : ''}</div>`
  const counts = () =>
    `<div class="summaries">${summary('全部记录', records.length)}${summary('匹配记录', visible().length)}${fields
      .filter((f) => /单价|数量|奶量|金额|成本|饮水量/.test(f))
      .slice(0, 1)
      .map((f) =>
        summary(
          f + '合计',
          visible()
            .reduce((a, r) => a + (Number(r.values[f]) || 0), 0)
            .toFixed(2),
        ),
      )
      .join('')}</div>`
  function flash(t) {
    const node = $('output')
    node.textContent = t
    node.hidden = false
    clearTimeout(node.timer)
    node.timer = setTimeout(() => (node.hidden = true), 1800)
  }
  store('close', () => $('dialog').close())
  store('edit', openEdit)
  store('new', () => openEdit())
  store('check', (id) => {
    const r = rowId(id)
    r.done = !r.done
    paint()
  })
  store('delete', (id) =>
    open('删除这条记录？', '<p>删除后无法恢复。</p>', '确认删除', () => {
      records.splice(records.indexOf(rowId(id)), 1)
      paint()
    }),
  )
  store('filter', (v) => {
    filter = v
    render()
  })
  store('tab', setTab)
  const views = {}
  const defaultView = () => {
    const finished = records.filter((r) => r.done).length
    const stats =
      kind === 'tasks'
        ? `<div class="progress"><div style="width:${(finished / Math.max(records.length, 1)) * 100}%"></div></div><p>已完成 ${finished} / ${records.length} 项</p>`
        : ''
    const keys = ['阅读状态', '跟进阶段', '分类', '状态'].find((f) => fields.includes(f))
    const options =
      kind === 'tasks'
        ? ['全部', '未完成', '已完成']
        : keys
          ? ['全部', ...(choices[keys] || [...new Set(records.map((r) => r.values[keys]).filter(Boolean))])]
          : []
    const goal =
      p.goal && fields.includes('饮水量')
        ? records.filter((r) => r.values.日期 === today).reduce((a, r) => a + (+r.values.饮水量 || 0), 0)
        : null
    const goalbar =
      goal === null
        ? ''
        : '<p>今日饮水量 ' +
          goal +
          ' / ' +
          p.goal +
          ' ml</p><div class="progress"><div style="width:' +
          Math.min(100, (100 * goal) / p.goal) +
          '%"></div></div>'
    const filterbar = `<div class="row wrap tool">${tabs(options)}${search()}</div>`
    const quick =
      kind === 'tasks'
        ? `<form id="quick" class="row">${field('item', 'placeholder="添加新任务，按回车保存" aria-label="新任务" maxlength="180" required')}<button class="primary">添加</button></form>`
        : ''
    const card = ['notes', 'books'].includes(kind)
    const cards =
      visible()
        .map(
          (r) =>
            `<article class="panel"><h2>${esc(r.values[fields[0]])}</h2><p class="note">${esc(r.values[fields[1]])}</p><div class="chips">${extras(r, 2)}</div>${operate(r)}</article>`,
        )
        .join('') || none()
    const body = card
      ? `<div class="cards">${cards}</div>`
      : `<section class="panel">${stats}${quick}${list(visible())}</section>`
    return `<section class="wrapApp">${top()}${p.stats || kind === 'inventory' ? counts() : ''}${goalbar}${filterbar}${body}</section>`
  }
  // @view money
  views.money = () => {
    const sum = (type) =>
      records.reduce((a, r) => a + (r.values.类型 === type ? Number(r.values.金额) : 0), 0)
    const income = sum('收入'),
      expense = sum('支出')
    const months = Array.from({ length: 7 }, (_, i) => {
      const d = new Date()
      d.setDate(1)
      d.setMonth(d.getMonth() + i - 6)
      return d.getFullYear() + '-' + pad(d.getMonth() + 1)
    })
    const monthly = months.map((month) =>
      ['收入', '支出'].map((type) =>
        records
          .filter((r) => r.values.日期?.startsWith(month) && r.values.类型 === type)
          .reduce((a, r) => a + Number(r.values.金额), 0),
      ),
    )
    const max = Math.max(1, ...monthly.flat())
    const bars = monthly
      .map(
        (values, i) =>
          `<div class="bar"><div style="height:${(values[0] / max) * 100}%" title="收入 ¥${cash(values[0])}"></div><div style="height:${(values[1] / max) * 100}%" title="支出 ¥${cash(values[1])}"></div><small>${Number(months[i].slice(-2))}月</small></div>`,
      )
      .join('')
    const rows = visible()
      .map(
        (r) =>
          `<div class="row line"><div class="grow"><b>${esc(r.values.项目)}</b><div class="subtext">${esc(r.values.分类)} · ${esc(r.values.日期)}</div>${extras(r, 5)}</div><b style="color:${r.values.类型 === '收入' ? '#15906a' : 'inherit'}">${r.values.类型 === '收入' ? '+' : '−'} ¥${cash(r.values.金额)}</b>${operate(r)}</div>`,
      )
      .join('')
    const cats = [...new Set(records.map((r) => r.values.分类).filter(Boolean))]
    const slices = cats
      .map((c, i) => [
        c,
        records
          .filter((r) => r.values.分类 === c && r.values.类型 === '支出')
          .reduce((a, r) => a + Number(r.values.金额), 0),
        ['var(--color)', '#96a7ff', '#56cfbe', '#ffb77b', '#c0c2d8'][i % 5],
      ])
      .filter((x) => x[1])
    let acc = 0
    const pie = slices
      .map(([, val, c]) => c + ' ' + acc + '% ' + (acc += (val / expense) * 100) + '%')
      .join(',')
    return `<section class="wrapApp finance"><div class="row head"><h1>${title}</h1>${plus('记一笔')}</div>
   <div class="summaries">${summary('总余额', '¥' + cash(income - expense))}${summary('总收入', '¥' + cash(income))}${summary('总支出', '¥' + cash(expense))}</div>
   ${p.goal ? '<p>预算剩余 ¥' + cash(p.goal - expense) + '</p>' : ''}
   <div class="charts"><div class="panel"><div class="row"><h2>收支趋势</h2><small>近 7 个月</small></div><div class="bars">${bars}</div><small>收入 <i></i>　支出 <i style="background:#bfcbff"></i></small></div>
   <div class="panel"><h2>支出分布</h2><div class="pie" style="background:conic-gradient(${pie || 'var(--line) 0% 100%'})"></div><div class="chips">${slices.map(([c, v, color]) => `<small><i style="background:${color}"></i> ${esc(c)} ${Math.round((v / expense) * 100)}%</small>`).join('')}</div></div></div>
   <section class="panel"><div class="row wrap"><h2>账单明细</h2>${search()}</div>${tabs(['全部', '收入', '支出', ...cats])}${rows || none()}</section></section>`
  }
  // @view travel
  views.travel = () => {
    const dates = [...new Set(visible().map((r) => r.values.日期 || '待定'))].sort()
    return `<div class="cover landscape"><div class="row"><b class="wordmark">Wander.</b>${button('我的行程', 'jump', 'glass')}</div><div class="coverText"><h1>${p.city ? esc(p.city) : 'Explore the<br>World'}</h1><p>${esc(p.intro) || title}</p>${button('＋ 添加行程', 'new', 'white')}</div></div>
   <section class="wrapApp" id="detail"><div class="row wrap"><h2>我的行程 · ${records.length} 个地点</h2>${search()}${plus('添加行程')}</div>
   ${
     dates
       .map(
         (d) =>
           `<h3>${esc(d)}</h3><div class="panel">${list(
             visible()
               .filter((r) => (r.values.日期 || '待定') === d)
               .sort((a, b) => a.values.时间.localeCompare(b.values.时间)),
           )}</div>`,
       )
       .join('') || none()
   }</section>`
  }
  // @view portfolio web
  views.portfolio = views.web = () => {
    const website = kind === 'web'
    const headline = website ? title : p.author ? esc(p.author) : 'Alex<br> Lin<span>.</span>'
    const details = website
      ? '<h2>关于我们</h2><p>' + esc(p.intro || p.title) + '</p><h3>联系与留言</h3>' + list(visible())
      : '<div class="cards">' +
        (visible()
          .map(
            (r, i) =>
              `<article class="panel"><h2>${esc(r.values[fields[0]])}</h2><p class="note">${esc(r.values[fields[1]])}</p>${extras(r, 2)}${operate(r)}</article>`,
          )
          .join('') || none()) +
        '</div>'
    return `<div class="cover portrait"><div class="row"><b class="wordmark">${website ? 'STUDIO' : esc(p.author || 'AL') + '®'}</b>${button(website ? '关于我们' : '项目作品', 'jump', 'bare')}</div><div class="coverText"><h1>${headline}</h1><p>${esc(p.intro) || (website ? '把灵感融入日常' : title)}</p>${button(website ? '给我们留言' : '联系我', website ? 'new' : 'contact', 'primary')}</div></div>
  <section class="wrapApp" id="detail"><div class="row wrap head"><h2>${website ? '服务与联系' : '精选作品'}</h2>${search()}${plus(website ? '留言' : '新增作品')}</div>${details}</section>`
  }
  store('contact', () => open('联系我', `<p>${esc(p.email || 'alex@example.com')}</p>`, '好的', () => {}))
  // @view timer
  views.timer = () => {
    const timer = (state.timer ||= { break: false, count: 0 })
    if (timer.spec !== p.minutes + '|' + p.rest) {
      timer.spec = p.minutes + '|' + p.rest
      timer.minutes = p.minutes
      timer.rest = p.rest
      timer.left = null
      timer.end = null
    }
    const length = (timer.break ? timer.rest : timer.minutes) * 60
    let remain = () =>
      timer.end ? Math.max(0, Math.ceil((timer.end - Date.now()) / 1000)) : (timer.left ?? length)
    const label = (n) => pad(Math.floor(n / 60)) + ':' + pad(n % 60)
    const done = () => {
      if (!timer.break) timer.count++
      timer.end = null
      timer.left = null
      timer.break = !timer.break
      paint()
      flash(timer.break ? '专注完成，休息一下' : '休息结束')
    }
    if (timer.end)
      tick = setInterval(() => {
        if (!remain()) done()
        else $('#clock').textContent = label(remain())
      }, 260)
    store('duration', () =>
      open(
        '设置时长',
        '<label>专注分钟' +
          field('minutes', 'type="number" min="1" max="180" required', timer.minutes || p.minutes) +
          '</label><label>休息分钟' +
          field('rest', 'type="number" min="1" max="60" required', timer.rest || p.rest) +
          '</label>',
        '应用并重置',
        (form) => {
          timer.minutes = Number(form.minutes)
          timer.rest = Number(form.rest)
          actions.reset()
        },
      ),
    )
    store('play', () => {
      if (timer.end) {
        timer.left = remain()
        timer.end = null
      } else timer.end = Date.now() + remain() * 1000
      paint()
    })
    store('reset', () => {
      timer.left = timer.end = null
      paint()
    })
    store('switch', (v) => {
      timer.break = v === 'rest'
      actions.reset()
    })
    return `<div class="timerScreen"><div class="row"><b class="wordmark">Focus.</b>${button('设置时长', 'duration', 'glass')}</div>
   <div class="timerCenter"><div class="row center">${button('专注', 'switch', timer.break ? 'glass' : 'white', 'work')}${button('休息', 'switch', timer.break ? 'white' : 'glass', 'rest')}</div>
   <strong id="clock">${label(remain())}</strong><div class="row center">${button(timer.end ? '暂停' : timer.left ? '继续' : '开始', 'play', 'white play')}${button('重置', 'reset', 'glass')}</div></div>
   <div class="center row">${esc(p.intro || p.title)}　已完成 ${timer.count} 次专注</div></div>`
  }
  // @view habit
  views.habit = () => {
    const days = Array.from({ length: 7 }, (_, i) => date(i - 6))
    const count = records.filter((r) => r.days.includes(today)).length
    const lines = visible()
      .map((r) => {
        let streak = 0
        while (r.days.includes(date(-streak))) streak++
        return `<div class="habitline"><div><b>${esc(r.values[fields[0]])}</b><small>连续 ${streak} 天</small>${extras(r)}</div><div class="week">${days.map((d) => button(r.days.includes(d) ? '✓' : d.slice(-2), 'tick', r.days.includes(d) ? 'checked' : 'quiet', r.id + '|' + d, esc(r.values[fields[0]]) + ' ' + d)).join('')}</div>${operate(r)}</div>`
      })
      .join('')
    return `<section class="wrapApp">${top()}<div class="summaries">${summary('今日完成', count + ' / ' + records.length)}${summary('累计打卡', records.reduce((a, r) => a + r.days.length, 0) + ' 次')}</div><section class="panel"><div class="row wrap"><h2>最近七天</h2>${search()}<small>今天 ${today}</small></div>${lines || none()}</section></section>`
  }
  store('tick', (v) => {
    let [id, d] = v.split('|'),
      r = rowId(id)
    if (r.days.includes(d)) r.days = r.days.filter((x) => x !== d)
    else r.days.push(d)
    paint()
  })
  // @view board
  views.board = () => {
    const cols = choices.阶段
      .map((s) => {
        const subset = visible().filter((r) => (r.values.阶段 || '待处理') === s)
        return `<section class="lane"><h3>${esc(s)} <small>${subset.length}</small></h3>${subset.map((r) => `<article class="panel" draggable="true" data-id="${r.id}"><b>${esc(r.values.任务)}</b><p>${esc(r.values.负责人)}</p>${extras(r, 3)}<div class="row wrap">${select('move' + r.id, choices.阶段, s)}${operate(r)}</div></article>`).join('')}${button('＋ 添加任务', 'newStage', 'quiet', s)}</section>`
      })
      .join('')
    return `<section class="wrapApp">${top()}${search()}${p.stats ? counts() : ''}<div class="lanes">${cols}</div></section>`
  }
  store('newStage', (s) => openEdit('', { 阶段: s }))
  document.addEventListener('change', (e) => {
    if (e.target.name?.startsWith('move')) {
      rowId(e.target.name.slice(4)).values.阶段 = e.target.value
      paint()
    }
  })
  document.addEventListener('dragstart', (e) => {
    if (e.target.dataset.id) e.dataTransfer.setData('text/plain', e.target.dataset.id)
  })
  document.addEventListener('dragover', (e) => {
    if (e.target.closest('.lane')) e.preventDefault()
  })
  document.addEventListener('drop', (e) => {
    const lane = e.target.closest('.lane'),
      r = rowId(e.dataTransfer.getData('text/plain'))
    if (lane && r) {
      e.preventDefault()
      r.values.阶段 = lane.querySelector('[data-act="newStage"]').dataset.value
      paint()
    }
  })
  // @view weather
  views.weather = () =>
    `<section class="wrapApp">${top()}<p>本地天气记录 · 初始数据为示例，可手动更新</p>${search()}<div class="cards">${
      visible()
        .map(
          (r) =>
            `<div class="panel"><h2>${esc(r.values.城市)}</h2><h1>${esc(r.values.气温)}°C</h1>${extras(r, 2)}${operate(r)}</div>`,
        )
        .join('') || none()
    }</div></section>`
  // @view end
  // @view calc
  views.calc = () => {
    const n = state.number || '0'
    return `<section class="wrapApp compact">${top(false)}<div class="panel"><h1 class="display">${esc(state.op ? state.first + ' ' + state.op + ' ' : '')}${esc(n)}</h1><div class="keys">${['C', '±', '⌫', '÷', '7', '8', '9', '×', '4', '5', '6', '−', '1', '2', '3', '+', '0', '.', '='].map((s) => button(s, 'key', /[+÷=×−]/.test(s) ? 'primary' : 'quiet', s)).join('')}</div></div><div class="row"><h3>计算历史</h3>${button('清空', 'clear', 'bare')}</div>${(state.history || []).map((v) => '<p>' + esc(v) + '</p>').join('')}</section>`
  }
  store('clear', () => {
    state.history = []
    paint()
  })
  store('key', (k) => {
    let n = state.number || '0'
    if (k === 'C') {
      delete state.first
      delete state.op
      state.number = '0'
    } else if (k === '±') state.number = String(-Number(n))
    else if (k === '⌫') state.number = n.slice(0, -1) || '0'
    else if (/^\d|\./.test(k)) {
      if (state.ready) {
        n = '0'
        state.ready = false
      }
      if (k !== '.' || !n.includes('.')) state.number = n === '0' && k !== '.' ? k : n + k
    } else {
      if (state.op && !state.ready) {
        const a = Number(state.first),
          b = Number(n)
        const result = { '+': a + b, '−': a - b, '×': a * b, '÷': a / b }[state.op]
        if (!isFinite(result)) {
          flash('无法计算')
          return
        }
        const answer = Number(result.toPrecision(12)).toString()
        ;(state.history ||= []).unshift(a + ' ' + state.op + ' ' + b + ' = ' + answer)
        state.history = state.history.slice(0, 28)
        state.number = answer
      }
      state.first = state.number || '0'
      state.op = k === '=' ? '' : k
      state.ready = true
    }
    paint()
  })
  // @view quiz
  views.quiz = () => {
    state.questions ||= [
      ['apple 的意思是？', '苹果', '橘子'],
      ['ribbon 的意思是？', '缎带', '纽扣'],
      ['coffee 的意思是？', '咖啡', '果汁'],
    ]
    const i = state.i || 0,
      q = state.questions[i]
    const content = q
      ? `<small>${i + 1} / ${state.questions.length}</small><h2>${esc(q[0])}</h2>${(i % 2 ? [2, 1] : [1, 2]).map((n) => button(esc(q[n]), 'answer', 'wide quiet', n)).join('')}`
      : `<h2>答对 ${state.score || 0} / ${state.questions.length} 题</h2>${button('再来一次', 'again', 'primary')}`
    return `<section class="wrapApp compact">${top(false)}<section class="panel">${content}</section>${button('自设题目', 'addQuiz', 'quiet')}</section>`
  }
  store('answer', (v) => {
    state.i = (state.i || 0) + 1
    if (v === '1') state.score = (state.score || 0) + 1
    paint()
    flash(v === '1' ? '答对了' : '再接再厉')
  })
  store('again', () => {
    state.i = state.score = 0
    paint()
  })
  store('addQuiz', () =>
    open(
      '添加题目',
      ['题目', '正确答案', '干扰项'].map((k) => field(k, 'required placeholder="' + k + '"')).join(''),
      '保存',
      (v) => {
        state.questions.push(Object.values(v))
        paint()
      },
    ),
  )
  // @view draw
  views.draw = () => {
    state.options ||= p.items || ['去公园', '逛书店', '看电影', '喝咖啡']
    return `<section class="wrapApp compact">${top(false)}<div class="panel centerText"><h1>${esc(state.pick || '准备好了吗？')}</h1>${button('随机选择', 'pick', 'primary')}<p>${esc(state.options.join(' · '))}</p>${button('编辑选项', 'choices', 'quiet')}</div><h3>历史结果</h3>${esc(state.history?.join(' · ') || '')}</section>`
  }
  store('choices', () =>
    open(
      '选项，每行一个',
      '<textarea name="options" rows="8" required>' + esc(state.options.join('\n')) + '</textarea>',
      '保存',
      (v) => {
        const opts = v.options
          .split(/[\n、,，]/)
          .map((x) => x.trim())
          .filter(Boolean)
        if (!opts.length) return false
        state.options = opts
        state.pick = ''
        paint()
      },
    ),
  )
  store('pick', () => {
    state.pick = state.options[Math.floor(Math.random() * state.options.length)]
    state.history = [state.pick, ...(state.history || [])].slice(0, 50)
    paint()
  })
  // @view game
  views.game = () => {
    if (!state.deck) {
      state.deck = [...'☀♣▲☂◆♫☾✿☀♣▲☂◆♫☾✿']
      for (let i = 15; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        ;[state.deck[i], state.deck[j]] = [state.deck[j], state.deck[i]]
      }
      state.solved = []
      state.steps = 0
      current = []
    }
    if (!Array.isArray(current)) current = []
    return `<section class="wrapApp compact">${top(false)}<div class="row"><span>步数 ${state.steps} · 最佳 ${state.best || '无'}</span>${button('重新开始', 'restart', 'quiet')}</div><div class="keys boardgame">${state.deck.map((v, i) => button(state.solved.includes(i) || current.includes(i) ? v : '?', 'flip', state.solved.includes(i) ? 'quiet' : 'primary', i)).join('')}</div>${state.solved.length === 16 ? '<h2>全部配对成功！</h2>' : ''}</section>`
  }
  store('restart', () => {
    state.deck = null
    render()
    save()
  })
  store('flip', (v) => {
    let i = +v
    if (current.length === 2 || state.solved.includes(i) || current.includes(i)) return
    current.push(i)
    if (current.length === 2) {
      state.steps++
      if (state.deck[current[0]] === state.deck[i]) {
        state.solved.push(...current)
        current = []
        if (state.solved.length === 16) state.best = Math.min(state.best || Infinity, state.steps)
      } else
        setTimeout(() => {
          current = []
          render()
        }, 800)
    }
    paint()
  })
  // @view store
  views.store = () => {
    const drinks = /咖啡|饮|点单|点餐/.test(p.title)
    const products = (state.products ||= /水果/.test(p.title)
      ? [
          ['红富士苹果', '苹果', 8],
          ['脐橙', '柑橘', 7],
          ['香蕉', '热带', 6],
          ['芒果', '热带', 12],
        ]
      : drinks
        ? [
            ['美式咖啡', '经典', 22],
            ['燕麦拿铁', '经典', 32],
            ['抹茶拿铁', '特调', 28],
            ['椰青美式', '特调', 29],
          ]
        : [
            ['亚麻手提袋', '日用', 59],
            ['旅行手账本', '文具', 35],
            ['陶瓷马克杯', '日用', 68],
            ['山野明信片', '文具', 12],
          ])
    const cart = (state.cart ||= {})
    const total = products.reduce((a, r, i) => a + (cart[i] || 0) * r[2], 0)
    const cards = products
      .map(([n, c, v], i) =>
        filter === '全部' || filter === c
          ? `<div class="panel"><small>${esc(c)}</small><h2>${esc(n)}</h2><div class="row"><b>¥${cash(v)}</b><div class="row">${cart[i] ? button('−', 'minus', 'quiet', i) + cart[i] : ''}${button('＋', 'addCart', 'primary', i, '加入购物车')}</div></div></div>`
          : '',
      )
      .join('')
    return `<section class="wrapApp">${top(false)}<div class="row wrap">${tabs(['全部', ...new Set(products.map((p) => p[1]))])}${button('新增商品', 'createProduct', 'quiet')}</div><div class="cards">${cards}</div><div class="row panel"><b>购物车 · ¥${cash(total)}</b>${button('确认下单', 'order', 'primary')}</div><h3>我的订单</h3>${(state.orders || []).map((o) => '<p>' + esc(o) + '</p>').join('') || none()}</section>`
  }
  store('createProduct', () =>
    open(
      '添加商品',
      field('商品名', 'required placeholder="商品名"') +
        field('分类', 'required placeholder="分类"') +
        field('价格', 'required placeholder="价格" type="number" min="0.01" step="0.01"'),
      '添加',
      (v) => {
        state.products.push([v.商品名, v.分类, Number(v.价格)])
        filter = '全部'
        paint()
      },
    ),
  )
  store('addCart', (i) => {
    state.cart[i] = (state.cart[i] || 0) + 1
    paint()
  })
  store('minus', (i) => {
    state.cart[i]--
    paint()
  })
  store('order', () => {
    const items = state.products
      .map(([n, , v], i) => (state.cart[i] ? n + ' × ' + state.cart[i] + ' ¥' + cash(v * state.cart[i]) : ''))
      .filter(Boolean)
    if (!items.length) return flash('请先选购商品')
    open(
      '确认订单',
      '<p>' + esc(items.join('、')) + '</p><small>仅在本地保存，不会产生付款。</small>',
      '保存订单',
      () => {
        ;(state.orders ||= []).unshift(today + ' ' + items.join('、'))
        state.cart = {}
        paint()
      },
    )
  })
  // @view end
  store('jump', () => $('#detail')?.scrollIntoView({ behavior: 'smooth' }))
  function render() {
    clearInterval(tick)
    const bar =
      spec.length > 1
        ? '<nav>' +
          spec
            .map((page, i) => button(esc(page.unit), 'tab', i === active ? 'primary' : 'quiet', i))
            .join('') +
          '</nav>'
        : ''
    root.innerHTML = bar + (views[kind] || defaultView)()
  }
  document.addEventListener('click', (event) => {
    const target = event.target.closest('button[data-act]')
    if (target) actions[target.dataset.act]?.(target.dataset.value)
  })
  document.addEventListener('submit', (event) => {
    event.preventDefault()
    const form = Object.fromEntries(new FormData(event.target))
    if (event.target.id === 'edit') {
      if (dialogAction(form) !== false) $('dialog').close()
    } else if (form.item?.trim()) {
      records.unshift({ id: Date.now(), values: { [fields[0]]: form.item.trim() }, done: false, days: [] })
      filter = '全部'
      query = ''
      paint()
      $('[name="item"]')?.focus()
    }
  })
  document.addEventListener('input', (event) => {
    if (event.target.name !== 'search') return
    query = event.target.value
    const cursor = event.target.selectionStart
    render()
    const input = $('input[name="search"]')
    input.focus()
    input.setSelectionRange(cursor, cursor)
  })
  setTab(0)
}
