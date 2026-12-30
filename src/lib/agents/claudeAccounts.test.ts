import { describe, expect, it } from 'vitest'

import { pickBestAccountByQuota } from './claudeAccounts'

describe('pickBestAccountByQuota', () => {
  const accounts = [
    { id: 'default', label: 'Conta padrão', configDir: '', email: 'a@test.com' },
    { id: 'c2', label: 'Conta 2', configDir: 'D:\\ClaudeContas\\conta-2', email: 'b@test.com' },
    { id: 'c3', label: 'Conta 3', configDir: 'D:\\ClaudeContas\\conta-3', email: 'c@test.com' },
  ]

  it('picks the account with the lowest peak utilization below 95%', () => {
    expect(
      pickBestAccountByQuota(accounts, [
        {
          configDir: '',
          usage: { five_hour: { utilization: 62 }, seven_day: { utilization: 40 } },
        },
        {
          configDir: 'D:\\ClaudeContas\\conta-2',
          usage: { five_hour: { utilization: 12 }, seven_day: { utilization: 18 } },
        },
        {
          configDir: 'D:\\ClaudeContas\\conta-3',
          usage: { five_hour: { utilization: 96 }, seven_day: { utilization: 5 } },
        },
      ]),
    ).toBe('D:\\ClaudeContas\\conta-2')
  })

  it('returns null when no account has readable non-exhausted quota', () => {
    expect(
      pickBestAccountByQuota(accounts, [
        { configDir: '', usage: null },
        {
          configDir: 'D:\\ClaudeContas\\conta-2',
          usage: { five_hour: { utilization: 98 }, seven_day: { utilization: 20 } },
        },
      ]),
    ).toBeNull()
  })
})
