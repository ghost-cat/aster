import { Window } from 'happy-dom'
import fs from 'node:fs'
import { bundle } from '../build.mjs'
const lib = await bundle(['test/exports.js'])
export const wait = (ms) => new Promise((r) => setTimeout(r, ms))
export function browser() {
  const w = new Window({
    url: 'https://aster.test/',
    settings: {
      disableJavaScriptEvaluation: true,
      disableIframePageLoading: true,
      disableCSSFileLoading: true,
      disableJavaScriptFileLoading: true,
    },
  })
  w.console = console
  w.document.body.innerHTML = '<div id="root"></div>'
  w.eval(lib)
  return w
}
export function app(html, w = browser()) {
  const pre = html.split('<script>')
  w.document.body.innerHTML = pre[pre.length - 2].split('<body>')[1] || ''
  for (const group of pre.slice(1)) w.eval(group.split('</script>')[0])
  return w
}
export function studio(handler, hash = '') {
  const doc = fs.readFileSync('dist/index.html', 'utf-8')
  const w = browser()
  w.location.hash = hash
  w.fetch = handler
  w.TextDecoder = TextDecoder
  w.eval(doc.slice(doc.indexOf('<script>') + 8, doc.lastIndexOf('</script>')))
  return w
}
