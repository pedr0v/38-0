// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { RankingExplainer } from '../src/components/RankingExplainer'
import { WeekendLeague as WeekendLeagueCard } from '../src/components/WeekendLeague'
import { WeekendLeagueRanking } from '../src/components/WeekendLeagueRanking'
import { useWeekendLeague, weekendPointsMultiplier } from '../src/weekendLeague'
import { setLang } from '../src/i18n'
const mocks = vi.hoisted(() => ({ request: vi.fn(), now: vi.fn(), ranking: vi.fn() }))
vi.mock('../src/multiplayerClient', () => ({ multiplayerRequest: mocks.request }))
vi.mock('../src/serverClock', () => ({ serverNow: mocks.now }))
afterEach(() => { cleanup(); vi.clearAllMocks() })
function WeekendLeague(props: { busy: boolean; onJoin: () => void }) {
  return <WeekendLeagueCard {...props} onRanking={mocks.ranking} league={useWeekendLeague()} queue={{ loaded: true, error: false, humans: null, capacity: 16, timer: '' }} />
}
const event = { id: 'weekend-001', starts_at: '2026-10-02T18:00:00Z', ends_at: '2026-10-05T00:00:00Z', patron_cutoff_at: '2026-10-03T18:00:00Z', points_multiplier: 1.5, multiplier_starts_at: '2026-10-03T15:00:00Z', settled_at: null }
describe('Weekend League card', () => {
  it('exposes the multiplier only inside its persisted activation window', () => {
    expect(weekendPointsMultiplier(event, Date.parse('2026-10-03T14:59:59Z'))).toBe(1)
    expect(weekendPointsMultiplier(event, Date.parse(event.multiplier_starts_at!))).toBe(1.5)
    expect(weekendPointsMultiplier(event, Date.parse(event.ends_at))).toBe(1)
  })
  it('keeps enrollment open after the Patron snapshot and displays its own ranking', async () => {
    setLang('pt')
    mocks.now.mockReturnValue(Date.parse('2026-10-04T12:00:00Z'))
    mocks.request.mockResolvedValue({ ok: true, event, ranking: ['Campeão geral', 'Vice', 'Terceiro', 'Quarto'].map((display_name, i) => ({ rank: i + 1, user_id: `player-${i}`, display_name, total_points: 321 - i, titles: 2, rooms_played: 3 })) })
    const join = vi.fn()
    render(<WeekendLeague busy={false} onJoin={join} />)
    const button = await screen.findByRole('button', { name: 'Jogar desafio do fim de semana →' })
    expect((button as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(button)
    expect(join).toHaveBeenCalledOnce()
    expect(screen.getByText('Nenhuma sala em formação. Entre na fila para abrir a próxima!')).toBeTruthy()
    expect(screen.getByText(/Draft ao vivo · 16 técnicos · 4 grupos \+ mata-mata/)).toBeTruthy()
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(screen.queryByText('Quarto')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Ranking da Liga →' }))
    expect(mocks.ranking).toHaveBeenCalledOnce()
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.getByRole('list', { name: 'Top 3 da Liga' }).textContent).toContain('Campeão geral')
    expect(screen.queryByText(/Vagas vazias viram CPU/)).toBeNull()
    expect(screen.getByText(/MULTIPLICADOR ATIVO/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Como funciona?' }))
    expect(screen.getByText(/1,5× no ranking da Liga e no Passaporte/)).toBeTruthy()
    expect(screen.getByText(/Vagas vazias viram CPU/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Fechar como funciona' }))
    expect(screen.queryByText(/Vagas vazias viram CPU/)).toBeNull()
  })
  it('describes the drawn modes while WEEKEND_ROTATION is on and shows the mode of the forming room', async () => {
    setLang('pt')
    mocks.now.mockReturnValue(Date.parse('2026-10-02T19:00:00Z'))
    mocks.request.mockResolvedValue({ ok: true, event, ranking: [], weekendRotation: true, weekendLiveDraft: true })
    function Card() {
      return <WeekendLeagueCard busy={false} onJoin={vi.fn()} league={useWeekendLeague()} queue={{ loaded: true, error: false, humans: 5, capacity: 16, timer: '4:59', mode: 'Draft clássico · Só seleções · Mata-mata 16' }} />
    }
    render(<Card />)
    expect(await screen.findByText(/Modo sorteado em cada sala · 16 técnicos · Jogo único/)).toBeTruthy()
    expect(screen.queryByText(/4 grupos \+ mata-mata/)).toBeNull()
    expect(screen.getByRole('status').textContent).toContain('5/16 pessoas')
    expect(screen.getByText('Draft clássico · Só seleções · Mata-mata 16')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Como funciona?' }))
    expect(screen.getByText(/NOVIDADE: cada sala sorteia o modo\. Draft clássico \(pool inteira, só clubes ou só seleções\) ou draft ao vivo/)).toBeTruthy()
    expect(screen.queryByText(/ida e volta/)).toBeNull()
  })
  it('closes only at the event end and labels a settled ranking final', async () => {
    setLang('pt')
    mocks.now.mockReturnValue(Date.parse(event.ends_at))
    mocks.request.mockResolvedValue({ ok: true, event: { ...event, settled_at: event.ends_at }, ranking: [] })
    render(<WeekendLeague busy={false} onJoin={vi.fn()} />)
    expect((await screen.findByRole('button', { name: 'Fila fechada' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Ranking da Liga →' }))
    render(<WeekendLeagueRanking userId={null} />)
    expect(await screen.findByText('Resultado final · campeão geral')).toBeTruthy()
  })
})

describe('FdS edição Black card', () => {
  const black = { id: 'weekend-20261127', starts_at: '2026-11-27T11:00:00Z', ends_at: '2026-11-30T00:00:00Z', patron_cutoff_at: '2026-11-27T11:00:00Z', points_multiplier: 2, multiplier_starts_at: '2026-11-27T11:00:00Z', settled_at: null, champion_pix_brl: 100, edition_theme: 'black' }
  // A regular edition as maintain_weekend_league creates it: 1,5× from Saturday 00:00, Brasília.
  const regular = { id: 'weekend-20261113', starts_at: '2026-11-13T11:00:00Z', ends_at: '2026-11-16T00:00:00Z', patron_cutoff_at: '2026-11-13T11:00:00Z', points_multiplier: 1.5, multiplier_starts_at: '2026-11-14T03:00:00Z', settled_at: null, champion_pix_brl: 50, edition_theme: null }
  const league = (ev: typeof black | typeof event | typeof regular) => ({ event: ev, rows: [], error: false, loaded: true, open: true, watchCode: null, rotation: null })
  const queue = { loaded: true, error: false, humans: null, capacity: 16, timer: '' }
  // The open "Como funciona?" of the card for `ev` at `now`.
  function rules(ev: typeof event | typeof regular, now: string) {
    mocks.now.mockReturnValue(Date.parse(now))
    render(<WeekendLeagueCard busy={false} onJoin={vi.fn()} league={league(ev)} queue={queue} />)
    fireEvent.click(screen.getAllByRole('button', { expanded: false })[0])
    const text = document.getElementById('weekend-rules')?.textContent ?? ''
    cleanup()
    return text
  }
  it('tags the edition, counts 2× from Friday and pays R$100 in the rules', () => {
    setLang('pt')
    mocks.now.mockReturnValue(Date.parse('2026-11-27T11:01:00Z'))
    render(<WeekendLeagueCard busy={false} onJoin={vi.fn()} league={league(black)} queue={queue} />)
    expect(screen.getByText('FDS EDIÇÃO BLACK')).toBeTruthy()
    expect(screen.getByText(/MULTIPLICADOR ATIVO · 2× PONTOS/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Como funciona?' }))
    expect(screen.getByText(/^Multiplicador ativo: 2× no ranking da Liga e no Passaporte em todas as salas da edição, até domingo, 21h\./)).toBeTruthy()
    expect(screen.getByText(/Patrono dentro do prazo\? R\$100 no Pix\. \+ moldura exclusiva FDS BLACK\. Quem jogar ao menos uma sala ganha a moldura FDS BLACK de participante\./)).toBeTruthy()
    expect(screen.queryByText(/R\$50/)).toBeNull()
  })
  it('keeps the regular card: no Black tag, R$50, the frame and the 1,5× from Saturday 00h', () => {
    setLang('pt')
    // Saturday 12:00 in Brasília, with the multiplier on.
    mocks.now.mockReturnValue(Date.parse('2026-11-14T15:00:00Z'))
    render(<WeekendLeagueCard busy={false} onJoin={vi.fn()} league={league(regular)} queue={queue} />)
    expect(screen.queryByText(/BLACK/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Como funciona?' }))
    expect(screen.getByText(/Patrono dentro do prazo\? R\$50 no Pix\. \+ moldura exclusiva\./)).toBeTruthy()
    expect(screen.getByText(/^Multiplicador ativo: 1,5× no ranking da Liga e no Passaporte para salas que começarem a partir de sábado, 00h \(Brasília\)\. Salas já iniciadas continuam 1×\. Com menos de 4 humanos/)).toBeTruthy()
    expect(document.getElementById('weekend-rules')?.textContent).not.toMatch(/atualiza/i)
  })
  // A regular edition starts its multiplier on Saturday 00:00 (multiplier_starts_at), with no app
  // update: the rules name that start, as the Arena help names the day.
  it.each([
    ['pt', 'Multiplicador ativo: 1,5× no ranking da Liga e no Passaporte para salas que começarem a partir de sábado, 00h (Brasília). Salas já iniciadas continuam 1×.'],
    ['en', 'Multiplier active: 1.5× in the League ranking and Passport for rooms starting from Saturday midnight (Brasília time). Rooms already in progress stay at 1×.'],
    ['es', 'Multiplicador activo: 1,5× en el ranking de la Liga y el Pasaporte para salas que empiecen a partir del sábado, 00h (hora de Brasilia). Las salas ya iniciadas siguen en 1×.'],
  ] as const)('names the start of the multiplier of a regular edition, not an update (%s)', (lang, sentence) => {
    setLang(lang)
    // Saturday 00:00 and 12:00 and Sunday 20:59, Brasília.
    for (const now of ['2026-11-14T03:00:00Z', '2026-11-14T15:00:00Z', '2026-11-15T23:59:00Z']) {
      const text = rules(regular, now)
      expect(text, now).toContain(sentence)
      expect(text, now).not.toMatch(/atualiza|update|actualiza/i)
    }
  })
  it('reads the day and the hour of the start from multiplier_starts_at', () => {
    setLang('pt')
    // 3× from Sunday 00:00, Brasília.
    expect(rules({ ...regular, points_multiplier: 3, multiplier_starts_at: '2026-11-15T03:00:00Z' }, '2026-11-15T15:00:00Z'))
      .toContain('Multiplicador ativo: 3× no ranking da Liga e no Passaporte para salas que começarem a partir de domingo, 00h (Brasília).')
    // From Saturday 12:30, noon and 21:00, Brasília.
    const at = (start: string) => ({ ...regular, multiplier_starts_at: start })
    expect(rules(at('2026-11-14T15:30:00Z'), '2026-11-14T16:00:00Z')).toContain('para salas que começarem a partir de sábado, 12h30 (Brasília).')
    expect(rules(at('2026-11-15T00:00:00Z'), '2026-11-15T01:00:00Z')).toContain('para salas que começarem a partir de sábado, 21h (Brasília).')
    setLang('en')
    expect(rules(at('2026-11-14T15:30:00Z'), '2026-11-14T16:00:00Z')).toContain('for rooms starting from Saturday 12:30pm (Brasília time).')
    expect(rules(at('2026-11-14T15:00:00Z'), '2026-11-14T16:00:00Z')).toContain('for rooms starting from Saturday noon (Brasília time).')
    expect(rules(at('2026-11-15T00:00:00Z'), '2026-11-15T01:00:00Z')).toContain('for rooms starting from Saturday 9pm (Brasília time).')
    setLang('es')
    expect(rules(at('2026-11-14T15:30:00Z'), '2026-11-14T16:00:00Z')).toContain('para salas que empiecen a partir del sábado, 12h30 (hora de Brasilia).')
  })
  it('keeps the update wording of the pilot edition, which got the multiplier with an app update', () => {
    // weekend-001: 1,5× from Saturday 12:00, Brasília, after the update.
    for (const [lang, sentence] of [
      ['pt', 'Multiplicador ativo: 1,5× no ranking da Liga e no Passaporte para salas que começarem após a atualização. Salas já iniciadas continuam 1×.'],
      ['en', 'Multiplier active: 1.5× in the League ranking and Passport for rooms starting after the update. Rooms already in progress stay at 1×.'],
      ['es', 'Multiplicador activo: 1,5× en el ranking de la Liga y el Pasaporte para salas que empiecen después de la actualización. Las salas ya iniciadas siguen en 1×.'],
    ] as const) {
      setLang(lang)
      expect(rules(event, '2026-10-04T12:00:00Z')).toContain(sentence)
    }
  })
  it('writes the Black tag, rule and prize in English and Spanish', () => {
    mocks.now.mockReturnValue(Date.parse('2026-11-27T11:01:00Z'))
    for (const [lang, tag, rule, prize] of [
      ['en', 'BLACK EDITION', 'Multiplier active: 2× in the League ranking and Passport in every room of the edition, through Sunday 9pm.', /Patron by the deadline\? R\$100 via Pix\./],
      ['es', 'FDS EDICIÓN BLACK', 'Multiplicador activo: 2× en el ranking de la Liga y el Pasaporte en todas las salas de la edición, hasta el domingo, 21h.', /¿Patrono dentro del plazo\? R\$100 por Pix\./],
    ] as const) {
      setLang(lang)
      render(<WeekendLeagueCard busy={false} onJoin={vi.fn()} league={league(black)} queue={queue} />)
      expect(screen.getByText(tag)).toBeTruthy()
      fireEvent.click(screen.getAllByRole('button', { expanded: false })[0])
      expect(document.getElementById('weekend-rules')?.textContent).toContain(rule)
      expect(screen.getByText(prize)).toBeTruthy()
      cleanup()
    }
  })
})

describe('Arena scoring help and the Weekend League multiplier', () => {
  // weekend-20261127 as 0180 configures it (2× from the Friday 08:00 opening), and a regular
  // edition as maintain_weekend_league creates it (1,5× from Saturday 00:00, Brasília).
  const black = { id: 'weekend-20261127', starts_at: '2026-11-27T11:00:00Z', ends_at: '2026-11-30T00:00:00Z', patron_cutoff_at: '2026-11-27T11:00:00Z', points_multiplier: 2, multiplier_starts_at: '2026-11-27T11:00:00Z', settled_at: null, champion_pix_brl: 100, edition_theme: 'black' }
  const regular = { id: 'weekend-20261113', starts_at: '2026-11-13T11:00:00Z', ends_at: '2026-11-16T00:00:00Z', patron_cutoff_at: '2026-11-13T11:00:00Z', points_multiplier: 1.5, multiplier_starts_at: '2026-11-14T03:00:00Z', settled_at: null, champion_pix_brl: 50, edition_theme: null }
  // The Arena help with weekend_status answering `status` at `now`: its last paragraph, once the
  // answer is in.
  async function arenaNote(status: object | Promise<never>, now: string) {
    mocks.now.mockReturnValue(Date.parse(now))
    mocks.request.mockReturnValue(status instanceof Promise ? status : Promise.resolve(status))
    const { container } = render(<RankingExplainer variant="multiplayer-arena" />)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    const note = container.querySelector('details.daily-ranking-help > p:last-of-type')?.textContent ?? ''
    // The help asks weekend_status for the edition (a shared, cached request; the App already makes it).
    expect(mocks.request, note).toHaveBeenCalledWith('weekend_status')
    cleanup()
    return note
  }
  const open = (event: object) => ({ ok: true, event, ranking: [] })

  it.each([
    ['pt', 'Ele usa outro acúmulo e pode ser diferente do acréscimo da Arena. O bônus de 2× da Liga do Fim de Semana (desde sexta) não se aplica à Arena.'],
    ['en', 'It uses a different accumulation rule and can differ from the Arena increase. The Weekend League’s 2× bonus (since Friday) does not apply to Arena.'],
    ['es', 'Usa otra regla de acumulación y puede diferir del aumento de la Arena. El bono de 2× de la Liga del Fin de Semana (desde el viernes) no se aplica a la Arena.'],
  ] as const)('names the 2× of the FdS edição Black, since Friday (%s)', async (lang, sentence) => {
    setLang(lang)
    // Friday 08:01, Saturday 12:00 and Sunday 20:59 in Brasília.
    for (const now of ['2026-11-27T11:01:00Z', '2026-11-28T15:00:00Z', '2026-11-29T23:59:00Z']) {
      const note = await arenaNote(open(black), now)
      expect(note.endsWith(sentence), note).toBe(true)
      expect(note).not.toMatch(/1[,.]5×|sábado|Saturday/)
    }
  })

  it.each([
    ['pt', 'O bônus de 1,5× da Liga do Fim de Semana (a partir de sábado) não se aplica à Arena.'],
    ['en', 'The Weekend League’s 1.5× bonus (from Saturday) does not apply to Arena.'],
    ['es', 'El bono de 1,5× de la Liga del Fin de Semana (a partir del sábado) no se aplica a la Arena.'],
  ] as const)('keeps the 1,5× from Saturday in a regular edition, on Friday and over the weekend (%s)', async (lang, sentence) => {
    setLang(lang)
    // Friday 09:00 (before the multiplier), Saturday 00:01 and Sunday 20:59 in Brasília.
    for (const now of ['2026-11-13T12:00:00Z', '2026-11-14T03:01:00Z', '2026-11-15T23:59:00Z']) {
      const note = await arenaNote(open(regular), now)
      expect(note.endsWith(sentence), note).toBe(true)
    }
  })

  it('names no number when no edition is open: between editions, before the answer, without a multiplier or when the status fails', async () => {
    setLang('pt')
    const none = /acréscimo da Arena\. O bônus da Liga do Fim de Semana não se aplica à Arena\.$/
    // Monday after the FdS edição Black: weekend_status still sends it until the next Friday, which
    // may be a regular edition.
    expect(await arenaNote(open(black), '2026-11-30T12:00:00Z')).toMatch(none)
    // Thursday before it: weekend_status still sends the last edition, a regular one.
    expect(await arenaNote(open(regular), '2026-11-26T12:00:00Z')).toMatch(none)
    expect(await arenaNote(open({ ...regular, multiplier_starts_at: null }), '2026-11-14T12:00:00Z')).toMatch(none)
    expect(await arenaNote({ ok: true, event: null, ranking: [] }, '2026-11-28T15:00:00Z')).toMatch(none)
    expect(await arenaNote({ ok: false, error: 'function-failed' }, '2026-11-28T15:00:00Z')).toMatch(none)
    expect(await arenaNote(new Promise<never>(() => {}), '2026-11-28T15:00:00Z')).toMatch(none)
    setLang('en')
    expect(await arenaNote(open(black), '2026-11-30T12:00:00Z')).toMatch(/Arena increase\. The Weekend League bonus does not apply to Arena\.$/)
    setLang('es')
    expect(await arenaNote(open(black), '2026-11-30T12:00:00Z')).toMatch(/aumento de la Arena\. El bono de la Liga del Fin de Semana no se aplica a la Arena\.$/)
  })

  it('reads the value and the day from the edition, never from the code', async () => {
    setLang('pt')
    // A configure_weekend_edition with 3× from Sunday 00:00.
    expect(await arenaNote(open({ ...regular, points_multiplier: 3, multiplier_starts_at: '2026-11-15T03:00:00Z' }), '2026-11-14T12:00:00Z'))
      .toMatch(/O bônus de 3× da Liga do Fim de Semana \(a partir de domingo\) não se aplica à Arena\.$/)
    // 1,25× from the opening of a regular Friday.
    expect(await arenaNote(open({ ...regular, points_multiplier: 1.25, multiplier_starts_at: regular.starts_at }), '2026-11-14T12:00:00Z'))
      .toMatch(/O bônus de 1,25× da Liga do Fim de Semana \(desde sexta\) não se aplica à Arena\.$/)
    // A multiplier configured before the opening counts from the opening, on Friday.
    expect(await arenaNote(open({ ...black, multiplier_starts_at: '2026-11-26T11:00:00Z' }), '2026-11-28T15:00:00Z'))
      .toMatch(/O bônus de 2× da Liga do Fim de Semana \(desde sexta\) não se aplica à Arena\.$/)
  })
})

describe('Weekend queue feedback', () => {
  it('switches from joining to watching while a room is running, even after entries close', () => {
    setLang('pt')
    const onWatch = vi.fn(), onJoin = vi.fn()
    render(<WeekendLeagueCard busy={false} onJoin={onJoin} onWatch={onWatch} league={{ event, rows: [], error: false, loaded: true, open: false, watchCode: 'RUN123', rotation: null }} queue={{ loaded: true, error: false, humans: null, capacity: 16, timer: '' }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Sala em andamento — Assistir →' }))
    expect(onWatch).toHaveBeenCalledOnce()
    expect(onJoin).not.toHaveBeenCalled()
    expect(screen.queryByText(/Nenhuma sala em formação/)).toBeNull()
    expect(screen.getByText(/A próxima abre quando esta terminar/)).toBeTruthy()
  })

  it('distinguishes loading, failure, waiting, and countdown updates', () => {
    setLang('pt')
    const league = { event, rows: [], error: false, loaded: true, open: true, watchCode: null, rotation: null }
    const props = { busy: false, onJoin: vi.fn(), league }
    const queue = { loaded: false, error: false, humans: null, capacity: 16, timer: '' }
    const { rerender } = render(<WeekendLeagueCard {...props} queue={queue} />)
    expect(screen.getByText('Buscando sala em formação…')).toBeTruthy()
    expect(screen.queryByText(/Nenhuma sala em formação/)).toBeNull()
    rerender(<WeekendLeagueCard {...props} queue={{ ...queue, error: true }} />)
    expect(screen.getByText('Não foi possível atualizar a fila. Tentando novamente…')).toBeTruthy()
    rerender(<WeekendLeagueCard {...props} queue={{ ...queue, loaded: true, humans: 1, timer: 'Esperando jogadores (1/2)' }} />)
    expect(screen.getByRole('status').textContent).toContain('1/16 pessoas')
    expect(screen.getByText('Esperando jogadores (1/2)')).toBeTruthy()
    rerender(<WeekendLeagueCard {...props} queue={{ ...queue, loaded: true, humans: 9, timer: 'Começa em 03:59' }} />)
    expect(screen.getByText('Começa em 03:59')).toBeTruthy()
  })
})
