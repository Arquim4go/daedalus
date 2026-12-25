import { describe, expect, it } from 'vitest'

import type { ChatToolBlock } from '../types'
import { daedalusAction, foldOrchestration } from './chatOrchestration'

const tool = (id: string, name: string, isError = false): ChatToolBlock =>
  ({ kind: 'tool', id, name, input: {}, startedAt: 0, endedAt: 1, isError }) as ChatToolBlock

describe('chat orchestration', () => {
  it('reads the action from Claude and Codex tool names', () => {
    expect(daedalusAction('mcp__daedalus__daedalus_delegate')).toBe('delegate')
    expect(daedalusAction('daedalus.daedalus_check')).toBe('check')
    expect(daedalusAction('Bash')).toBeNull()
  })

  it('folds checks after a delegate into its count', () => {
    const fold = foldOrchestration([
      tool('a', 'mcp__daedalus__daedalus_check'),
      tool('d', 'mcp__daedalus__daedalus_delegate'),
      tool('c1', 'mcp__daedalus__daedalus_check'),
      tool('b', 'Bash'),
      tool('c2', 'mcp__daedalus__daedalus_status'),
      tool('c3', 'mcp__daedalus__daedalus_check', true),
      tool('r', 'mcp__daedalus__daedalus_release'),
    ])
    expect([...fold.hidden]).toEqual(['c1', 'c2'])
    expect(fold.checks.get('d')).toBe(2)
  })
})
