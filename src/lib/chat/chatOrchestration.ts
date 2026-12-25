import type { ChatToolBlock } from '../types'

export const DAEDALUS_TOOL = /^(?:mcp__daedalus__|daedalus\.)daedalus_(\w+)$/

export type DiagramStyle = 'clean' | 'sketch' | 'explain'

export const DIAGRAM_STYLES: DiagramStyle[] = ['clean', 'sketch', 'explain']

const FOLDED_ACTIONS = new Set(['check', 'status'])

export function daedalusAction(name: string): string | null {
  return DAEDALUS_TOOL.exec(name)?.[1] ?? null
}

export function firstLine(text: string, max: number): string {
  const line = text.trim().split('\n')[0] ?? ''
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

// Check/status calls after a delegate are counted on its card instead of listed as steps
export function foldOrchestration(tools: ChatToolBlock[]) {
  const checks = new Map<string, number>()
  const hidden = new Set<string>()
  let delegate: string | null = null
  for (const tool of tools) {
    const action = daedalusAction(tool.name)
    if (action === 'delegate') {
      delegate = tool.id
      checks.set(tool.id, 0)
    } else if (delegate && action && FOLDED_ACTIONS.has(action) && !tool.isError) {
      hidden.add(tool.id)
      checks.set(delegate, (checks.get(delegate) ?? 0) + 1)
    }
  }
  return { checks, hidden }
}
