import React, { useState } from 'react'
import {
  ChevronDown,
  ChevronUp,
  CircleAlert,
  CircleCheck,
  FilePenLine,
  FileText,
  LoaderCircle,
  Terminal,
  Trash2,
} from 'lucide-react'

const actions = {
  read: { Icon: FileText, label: '读取文件' },
  write: { Icon: FilePenLine, label: '写入文件' },
  delete: { Icon: Trash2, label: '删除文件' },
  command: { Icon: Terminal, label: '执行命令' },
}
const statuses = { done: '已完成', running: '进行中', failed: '失败', stopped: '已停止' }

function OperationGroup({ events }) {
  const [expanded, setExpanded] = useState(false)
  const limit = 3
  const running = events.find((event) => event.status === 'running')
  const preview = running ? [running, ...events.filter((event) => event !== running)] : events
  const visible = expanded ? events : preview.slice(0, limit)
  return (
    <ul className="activityOperations">
      {visible.map(({ kind, target, status, message }, index) => {
        const { Icon, label } = actions[kind]
        return (
          <li className="activityOperation" key={index} title={message}>
            <div className="operationContent">
              <Icon size={15} aria-hidden="true" />
              <span>{label}</span>
              <code>{target}</code>
              {Object.hasOwn(statuses, status) && (kind === 'command' || status !== 'done') && (
                <small className="operationStatus" data-status={status}>
                  {statuses[status]}
                </small>
              )}
            </div>
            {index === 0 && events.length > limit && (
              <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                {expanded ? '隐藏' : `显示另外 ${events.length - limit} 项`}
                {expanded ? (
                  <ChevronUp size={13} aria-hidden="true" />
                ) : (
                  <ChevronDown size={13} aria-hidden="true" />
                )}
              </button>
            )}
          </li>
        )
      })}
    </ul>
  )
}

export function TaskActivity({ steps = [], current, outcome = 'done' }) {
  const running = outcome === 'running'
  const [expanded, setExpanded] = useState(running)
  const groups = []
  let count = 0
  for (const step of steps) {
    if (step.type === 'phase') {
      groups.push({ summary: step.message, events: [] })
    } else if (step.type === 'activity' && Object.hasOwn(actions, step.kind)) {
      if (!groups.length) groups.push({ events: [] })
      groups.at(-1).events.push(step)
    } else {
      continue
    }
    count++
  }
  if (!count) return null

  const status = running ? '正在处理' : outcome === 'done' ? '已处理' : '已记录'
  const StatusIcon = running ? LoaderCircle : outcome === 'done' ? CircleCheck : CircleAlert
  const Chevron = expanded ? ChevronUp : ChevronDown
  return (
    <div className="taskActivity">
      <button
        type="button"
        className="activityToggle"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <StatusIcon className={running ? 'spin' : undefined} size={17} aria-hidden="true" />
        {status} {count} 步
        <Chevron size={14} aria-hidden="true" />
      </button>
      {running && (
        <div className={expanded ? 'activityAnnouncement' : 'activityCurrent'} role="status">
          {current}
        </div>
      )}
      {expanded && (
        <ol className="activityTimeline">
          {groups.map(({ summary, events }, index) => (
            <li key={index}>
              {summary && <div className="activitySummary">{summary}</div>}
              {events.length > 0 && <OperationGroup events={events} />}
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
