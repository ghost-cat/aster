import { build } from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
process.chdir(path.dirname(fileURLToPath(import.meta.url)))
export async function bundle(entryPoints = ['src/studio.jsx']) {
  const resources = fs.readdirSync('dist/assets').filter((file) => /\.(jpg|webp)$/i.test(file))
  const files = Object.fromEntries(
    resources.map((file) => [
      file.split('.')[0],
      'data:image/' +
        (file.endsWith('jpg') ? 'jpeg' : 'webp') +
        ';base64,' +
        fs.readFileSync('dist/assets/' + file).toString('base64'),
    ]),
  )
  const result = await build({
    entryPoints,
    bundle: true,
    write: false,
    minify: true,
    jsx: 'automatic',
    target: ['es2022'],
    charset: 'utf8',
    legalComments: 'none',
    plugins: [
      {
        name: 'source',
        setup(api) {
          api.onResolve({ filter: /\?text$/ }, (args) => ({
            path: path.resolve(args.resolveDir, args.path.slice(0, -5)),
            namespace: 'text',
          }))
          api.onLoad({ filter: /.*/, namespace: 'text' }, (args) => ({
            contents: fs.readFileSync(args.path, 'utf8'),
            loader: 'text',
          }))
          api.onResolve({ filter: /^artwork$/ }, () => ({ path: 'images', namespace: 'images' }))
          api.onLoad({ filter: /.*/, namespace: 'images' }, () => ({
            contents: 'export const images=' + JSON.stringify(files),
          }))
        },
      },
    ],
  })
  return result.outputFiles[0].text
}
async function make() {
  const app = await bundle()
  const credits = ['react', 'react-dom', 'scheduler', 'lucide-react']
    .map((pkg) => pkg + '\n' + fs.readFileSync('node_modules/' + pkg + '/LICENSE', 'utf8'))
    .join('\n\n')
    .replaceAll('--', '- -')
  const page =
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#d7e9ff"><title>Aster · AI 应用工坊</title><style>' +
    fs.readFileSync('src/studio.css', 'utf8') +
    '</style></head><body><div id="root"></div><script>' +
    app.replace(/<\/script/gi, '<\\/script') +
    '</script><!--\n' +
    credits +
    '\n--></body></html>'
  fs.writeFileSync('dist/index.html', page)
  console.log('Built dist/index.html, ' + Math.round(page.length / 1024) + ' KB')
}
if (path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await make()
  if (process.argv.includes('--watch')) fs.watch('src', () => make().catch(console.error))
}
