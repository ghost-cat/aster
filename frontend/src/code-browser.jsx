import React, { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Copy, FileText, Folder, Save } from 'lucide-react'
import { server } from './api.js'

function containsFile(tree, path) {
  return tree.some((entry) => entry.type === 'directory' ? containsFile(entry.children, path) : entry.path === path)
}

export function CodeBrowser({ active, toast, project, version, locked, onSave, onDirtyChange }) {
  const [selectedPath, select] = useState('index.html')
  const [expanded, setExpanded] = useState({})
  const [remoteTree, setRemoteTree] = useState(null)
  const [remoteFile, setRemoteFile] = useState(null)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [draft, setDraft] = useState(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const editor = useRef(null)
  const base = `projects/${project}`
  const tree = remoteTree?.version === version ? remoteTree.nodes : null
  const path = draft?.path || (tree && !containsFile(tree, selectedPath) ? 'index.html' : selectedPath)
  const file = remoteFile?.version === version && remoteFile.path === path ? remoteFile : null
  const dirty = draft !== null
  const stale = dirty && draft.version !== version
  const editable = !locked && !saving && !stale
  const content = draft?.content ?? file?.content

  useEffect(() => {
    if (!active || tree) return
    const controller = new AbortController()
    server(`${base}/files?version=${version}`, undefined, controller.signal)
      .then((response) => response.json())
      .then(({ tree: nodes }) => {
        if (!controller.signal.aborted) setRemoteTree({ version, nodes })
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message)
      })
    return () => controller.abort()
  }, [active, base, version, tree, retry])
  useEffect(() => {
    if (!active || !tree) return
    const controller = new AbortController()
    const query = new URLSearchParams({ version, path })
    server(`${base}/file?${query}`, undefined, controller.signal)
      .then((response) => response.json())
      .then((file) => {
        if (!controller.signal.aborted) setRemoteFile({ ...file, version })
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message)
      })
    return () => controller.abort()
  }, [active, base, version, tree, path, retry])
  useEffect(() => {
    onDirtyChange(dirty)
    if (!dirty) return
    const warn = (event) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty, onDirtyChange])
  if (!active) return null

  async function copy() {
    try {
      await navigator.clipboard.writeText(content)
    } catch {
      editor.current?.focus()
      editor.current?.select()
      if (!document.execCommand?.('copy')) {
        toast('请按 ⌘C 或 Ctrl+C 复制')
        return
      }
    }
    toast(`已复制 ${path.split('/').at(-1)}`)
  }

  async function save() {
    if (!dirty || !editable) return
    setSaving(true)
    setSaveError('')
    try {
      await onSave(draft.path, draft.content)
      setDraft(null)
      toast('代码已保存')
    } catch (e) {
      setSaveError(e.message)
    } finally {
      setSaving(false)
    }
  }

  function discard() {
    setDraft(null)
    setSaveError('')
  }

  const nodeItem = ({ path: nodePath, name, type, children }) => {
    if (type === 'directory') {
      const Chevron = expanded[nodePath] ? ChevronDown : ChevronRight
      return (
        <li key={nodePath}>
          <button
            type="button"
            aria-expanded={Boolean(expanded[nodePath])}
            onClick={() => setExpanded((open) => ({ ...open, [nodePath]: !open[nodePath] }))}
          >
            <Chevron size={14} aria-hidden="true" />
            <Folder size={16} aria-hidden="true" />
            {name}
          </button>
          {expanded[nodePath] && <ul>{children.map(nodeItem)}</ul>}
        </li>
      )
    }
    return (
      <li key={nodePath}>
        <button
          type="button"
          aria-current={nodePath === path ? 'true' : undefined}
          disabled={saving}
          onClick={() => {
            if (nodePath === path || (dirty && !window.confirm('当前文件还未保存。要放弃改动并打开另一个文件吗？'))) return
            discard()
            setError('')
            select(nodePath)
          }}
        >
          <FileText size={16} aria-hidden="true" />
          {name}
        </button>
      </li>
    )
  }

  return (
    <div className="codebrowser">
      <nav className="filetree" aria-label="应用文件">
        <ul>{tree?.map(nodeItem)}</ul>
      </nav>
      <div className="fileviewer">
        <div className="filebar">
          <span title={path}>{path}{dirty && ' · 未保存'}</span>
          <div className="fileActions">
            <button type="button" onClick={copy} disabled={content === undefined} aria-label="复制当前文件" title="复制当前文件">
              <Copy size={16} aria-hidden="true" />
            </button>
            {dirty && <button type="button" className="secondary" onClick={discard} disabled={saving}>放弃</button>}
            <button type="button" className="primary" onClick={save} disabled={!dirty || !editable} aria-label="保存文件">
              <Save size={15} aria-hidden="true" />
              {saving ? '保存中…' : '保存'}
            </button>
          </div>
        </div>
        {(stale || saveError) && <p className="fileSaveError" role="alert">{stale ? '当前版本已更新。可先复制草稿，再放弃旧稿并重新编辑。' : saveError}</p>}
        {content !== undefined ? (
          <textarea
            key={path}
            className="codearea"
            readOnly={!editable}
            spellCheck={false}
            aria-label={`${path} 内容`}
            ref={editor}
            value={content}
            onChange={(e) => {
              const text = e.target.value
              setDraft(text === file?.content ? null : { version, path, content: text })
              setSaveError('')
            }}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                e.preventDefault()
                save()
              }
            }}
          />
        ) : error ? (
          <div role="alert" className="previewEmpty">
            <p>{error}</p>
            <button
              className="secondary"
              onClick={() => {
                setError('')
                setRetry((value) => value + 1)
              }}
            >
              重试
            </button>
          </div>
        ) : (
          <p role="status" className="previewEmpty">
            正在读取项目文件…
          </p>
        )}
      </div>
    </div>
  )
}
