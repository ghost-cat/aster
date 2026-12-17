import { catalog, fieldsFor, previewSpec } from './catalog.js'
import engine from './engine.js?text'
import css from './generated.css?text'
import { images } from 'artwork'

const safeCode = (value) => JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
const escape = (txt) => String(txt).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
export const artMap = { travel: 'alpine', portfolio: 'portrait', timer: 'dusk', web: 'alpine' }
export function compile(p, cover, id = 'app', html = p.raw) {
  if (html) {
    if (!cover || !/^data:image\/(png|jpeg|webp);base64,[a-zA-Z0-9+/=]+$/.test(cover)) return html
    const art =
      '<img data-aster-image alt="" style="display:block;width:100%;height:clamp(120px,25vh,290px);object-fit:cover" src="' +
      cover +
      '">'
    if (/<img\b[^>]*data-aster-cover/i.test(html))
      return html.replace(/<img\b[^>]*data-aster-cover[^>]*>/i, art)
    if (html.includes('data-aster-cover'))
      return html.replace(
        /<\/head>/i,
        '<style>[data-aster-cover]{background-image:url("' +
          cover +
          '")!important;background-size:cover!important;background-position:center!important}</style></head>',
      )
    return html.replace(/<body\b[^>]*>/i, (tag) => tag + art)
  }
  const sections = [
    p,
    ...p.modules.map((key) => ({
      ...previewSpec(key),
      theme: p.theme,
      dark: p.dark,
      minutes: p.minutes,
      rest: p.rest,
      samples: p.samples,
    })),
  ]
  const kinds = sections.map((s) => s.kind)
  const spec = sections.map((s) => ({
    ...s,
    baseFields: ['registry', 'contacts', 'inventory', 'booking', 'books'].includes(s.kind)
      ? s.fields
      : fieldsFor[s.kind] || [],
    unit: catalog[s.kind][3],
  }))
  const source = engine
    .replace(/^ *\/\/ @view (.+)\n([\s\S]*?)(?=^ *\/\/ @view |(?![\s\S]))/gm, (block, keys, code) =>
      keys === 'end' || kinds.some((k) => keys.split(' ').includes(k)) ? code : '',
    )
    .replace(/^ *\/\/ @view end$/gm, '')
  const image = cover || images[artMap[p.kind]] || images[artMap[kinds.find((k) => artMap[k])]] || ''
  const hasHeader = cover && !kinds.some((k) => artMap[k])
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(p.title)}</title>
<style>${css}${hasHeader ? '.banner{background:var(--art) center/cover;height:clamp(100px,22vh,230px)}' : ''}</style>
</head>
<body>
${hasHeader ? '<div class="banner"></div>' : ''}<main></main><dialog></dialog><output hidden></output>
<script>
${source}

run(${JSON.stringify(spec, null, 2).replaceAll('<', '\\u003c')}, ${safeCode(image)}, ${safeCode('aster-' + id)});
</script>
</body></html>`
}

const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; media-src data: blob:; font-src data:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'">`
export function sandboxDoc(html, saved = {}, token = '') {
  const shim = `<script>
 (function(){
  const entries=new Map(Object.entries(${safeCode(saved)}));
  const sync=()=>{if(${safeCode(!!token)}) parent.postMessage({type:'aster-state',token:${safeCode(token)},values:Object.fromEntries(entries)},'*')};
  const storage={
    get length(){return entries.size},
    getItem(k){return entries.get(String(k))??null},
    setItem(k,v){entries.set(String(k),String(v));sync()},
    removeItem(k){entries.delete(String(k));sync()},
    key(n){return [...entries.keys()][n]??null},
    clear(){entries.clear();sync()}
  };
  Object.defineProperty(window,'localStorage',{value:storage});
  window.addEventListener('error',evt=>parent.postMessage({type:'aster-error',token:${safeCode(token)},message:evt.message},'*'))
 })()
 </script>`
  return (
    '<!doctype html>' +
    policy +
    shim +
    html
      .replace(/^\s*<!doctype[^>]*>/i, '')
      .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh\b[^>]*>/gi, '')
  )
}
export function thumbDoc(p, cover, html) {
  return sandboxDoc(compile(p, cover, undefined, html)).replace(
    '</head>',
    `<style>body{overflow:hidden}.money .wrapApp{width:93%}.money h1{font-size:30px}.money .summary{padding:18px}.money .summary b{font-size:32px}.money .charts{gap:20px}.money .pie{width:170px;padding:36px}.money .bars{height:170px}.timerCenter button{font-size:19px}.cover button{font-size:18px}</style></head>`,
  )
}
export const uid = () =>
  globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2)
