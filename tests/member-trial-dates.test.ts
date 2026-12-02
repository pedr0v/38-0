// The calendar of the 7-day trial (src/memberTrialDates.ts): the server dates the first charge at
// noon in Brasília, 7 Brasília days after the start, and every page prints the Brasília day. The
// instants are built in UTC and the process clock is moved to other time zones, so the result never
// depends on the machine that runs the suite.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { atNoonBrasilia } from '../src/memberTrialDates'

const ZONES = ['America/Sao_Paulo', 'Asia/Tokyo', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'UTC'] as const
const machineZone = process.env.TZ

afterEach(() => {
  if (machineZone === undefined) delete process.env.TZ
  else process.env.TZ = machineZone
})

describe.each(ZONES)('in the time zone %s', (zone) => {
  // A fresh page in that zone: nothing built in another zone (a formatter, say) is reused.
  async function inZone() {
    process.env.TZ = zone
    vi.resetModules()
    const [dates, trial, status, i18n] = await Promise.all([
      import('../src/memberTrialDates'), import('../src/memberTrial'), import('../src/memberTrialStatus'), import('../src/i18n'),
    ])
    i18n.setLang('pt')
    return { ...dates, ...trial, ...status }
  }

  it('dates the first charge from the Brasília day, across its midnight', async () => {
    const { brasiliaDay, memberTrialTerms, trialFirstChargeAt } = await inZone()
    // 23:30 in Brasília on 20/11 (21/11 in UTC and in Tokyo).
    const lateEvening = Date.parse('2026-11-21T02:30:00.000Z')
    expect(trialFirstChargeAt(lateEvening, 7).toISOString()).toBe('2026-11-27T15:00:00.000Z')
    expect(memberTrialTerms({ amount: 'R$10' }, trialFirstChargeAt(lateEvening, 7))).toContain('Em 27/11 cobramos R$10')
    // 00:30 in Brasília on 21/11 (still 20/11 in Pago Pago).
    const pastMidnight = Date.parse('2026-11-21T03:30:00.000Z')
    expect(trialFirstChargeAt(pastMidnight, 7).toISOString()).toBe('2026-11-28T15:00:00.000Z')
    expect(memberTrialTerms({ amount: 'R$10' }, trialFirstChargeAt(pastMidnight, 7))).toContain('Em 28/11 cobramos R$10')
    // Across the year.
    expect(trialFirstChargeAt(Date.parse('2026-12-28T03:30:00.000Z'), 7).toISOString()).toBe('2027-01-04T15:00:00.000Z')
    expect(brasiliaDay('2027-01-04T15:00:00.000Z')).toBe('04/01')
  })

  it('prints the server dates as the Brasília day', async () => {
    const { brasiliaDay, parseMemberTrialStatus, trialCanceledText, trialRunningTitle } = await inZone()
    // Noon in Brasília is 28/11 already in Kiritimati (UTC+14).
    const status = parseMemberTrialStatus({ provider: 'asaas', plan: 'card', startedAt: '2026-11-20T15:00:00.000Z', firstChargeAt: '2026-11-27T15:00:00.000Z', accessUntil: '2026-11-30T15:00:00.000Z' })!
    expect(trialRunningTitle(status)).toBe('Teste grátis até 27/11')
    expect(trialCanceledText('2026-11-27T15:00:00.000Z')).toBe('Teste cancelado. Você continua membro até 27/11 e nada será cobrado.')
    // 23:30 and 00:30 in Brasília.
    expect(brasiliaDay(new Date('2026-11-21T02:30:00.000Z'))).toBe('20/11')
    expect(brasiliaDay(Date.parse('2026-11-21T03:30:00.000Z'))).toBe('21/11')
  })
})

describe('the machine clock really moved', () => {
  it('reads another local day in Tokyo and in Kiritimati than in Brasília', () => {
    process.env.TZ = 'Asia/Tokyo'
    expect(new Date('2026-11-21T02:30:00.000Z').getDate()).toBe(21)
    process.env.TZ = 'Pacific/Kiritimati'
    expect(new Date('2026-11-27T15:00:00.000Z').getDate()).toBe(28)
    process.env.TZ = 'America/Sao_Paulo'
    expect(new Date('2026-11-21T02:30:00.000Z').getDate()).toBe(20)
  })
})

describe('noon in Brasília', () => {
  it('is 15:00:00Z to the millisecond', () => {
    expect(atNoonBrasilia(Date.parse('2026-11-27T15:00:00.000Z'))).toBe(true)
    expect(atNoonBrasilia(Date.parse('2026-11-27T15:00:00+00:00'))).toBe(true)
    expect(atNoonBrasilia(Date.parse('2026-11-27T12:00:00-03:00'))).toBe(true)
    expect(atNoonBrasilia(Date.parse('2026-11-27T15:00:01.000Z'))).toBe(false)
    expect(atNoonBrasilia(Date.parse('2026-11-27T12:00:00.000Z'))).toBe(false)
    expect(atNoonBrasilia(NaN)).toBe(false)
  })
})
