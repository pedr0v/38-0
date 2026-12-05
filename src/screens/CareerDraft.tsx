import { careerDivisionName } from '../career/calendar'
import { getLang, L } from '../i18n'
import { CAREER_DRAFT_TARGET, isCareerDraftDone, type CareerDraftState } from '../career/careerDraft'
import { monthlyWageBill } from '../career/economy'
import type { CareerPlayer, CareerState } from '../career/types'
import './CareerDraft.css'

interface Props {
  career: CareerState
  draft: CareerDraftState
  onPick: (playerId: string) => void
  onReroll: () => void
  onFinish: () => void
  onBack: () => void
}

const money = (value: number) => new Intl.NumberFormat(
  getLang() === 'pt' ? 'pt-BR' : getLang() === 'es' ? 'es-ES' : 'en-US',
  { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 },
).format(value)

function sectorOf(player: CareerPlayer): 'GOL' | 'DEF' | 'MID' | 'ATT' {
  if (player.pos.includes('GOL')) return 'GOL'
  if (player.pos.some((p) => p === 'ZAG' || p === 'LD' || p === 'LE')) return 'DEF'
  if (player.pos.some((p) => p === 'VOL' || p === 'MEI')) return 'MID'
  return 'ATT'
}

export function CareerDraft({ career, draft, onPick, onReroll, onFinish, onBack }: Props) {
  const done = isCareerDraftDone(draft)
  const wages = monthlyWageBill(draft.picked)
  const wageCap = career.finances.wageBudget
  const wagePct = Math.min(100, Math.round((wages / Math.max(1, wageCap)) * 100))
  const overWageCap = wages > wageCap

  const counts = { GOL: 0, DEF: 0, MID: 0, ATT: 0 }
  for (const p of draft.picked) counts[sectorOf(p)] += 1

  const avgOvr = draft.picked.length > 0
    ? Math.round(draft.picked.reduce((s, p) => s + p.overall, 0) / draft.picked.length)
    : 0

  return (
    <main className="career-draft">
      <header className="career-draft-head">
        <div>
          <p className="career-draft-kicker">
            {career.clubName.toUpperCase()} · {careerDivisionName(career.division, career.region)} · {L('MONTAGEM DO ELENCO', 'SQUAD DRAFT', 'ARMADO DE PLANTILLA')}
          </p>
          <h1>
            {done
              ? L('Elenco de 22 fechado!', '22-man squad complete!', '¡Plantilla de 22 lista!')
              : L(`Escolha ${draft.picked.length + 1} de ${CAREER_DRAFT_TARGET}`, `Pick ${draft.picked.length + 1} of ${CAREER_DRAFT_TARGET}`, `Elección ${draft.picked.length + 1} de ${CAREER_DRAFT_TARGET}`)}
          </h1>
          <p className="career-draft-sub">
            {L(
              'Escolha livre: monte titulares, reservas e jovens como preferir. Cuidado para não esquecer posições — improvisar derruba muito o OVR!',
              'Free choice: pick starters, backups and prospects however you want. Don’t forget key positions — playing out of position heavily drops OVR!',
              'Elección libre: arma titulares, suplentes y jóvenes a tu gusto. ¡Improvisar fuera de puesto baja mucho el OVR!',
            )}
          </p>
        </div>
        <button type="button" className="btn ghost mini" onClick={onBack}>
          ← {L('Carreira', 'Career', 'Carrera')}
        </button>
      </header>

      <section className="career-draft-bars" aria-label={L('Resumo da montagem', 'Draft summary', 'Resumen del armado')}>
        <div className="career-draft-stat">
          <span>{L('Folha salarial mensal', 'Monthly wage bill', 'Masa salarial mensual')}</span>
          <strong className={overWageCap ? 'is-danger' : undefined}>
            {money(wages)} / {money(wageCap)}
          </strong>
          <div className="career-draft-meter" aria-hidden="true">
            <div
              className={`career-draft-meter-fill${overWageCap ? ' is-danger' : ''}`}
              style={{ width: `${wagePct}%` }}
            />
          </div>
        </div>

        <div className="career-draft-sectors">
          <div className={counts.GOL === 0 && draft.picked.length >= 10 ? 'is-warn' : undefined}>
            <span>GOL</span>
            <strong>{counts.GOL}</strong>
          </div>
          <div>
            <span>DEF</span>
            <strong>{counts.DEF}</strong>
          </div>
          <div>
            <span>MEI</span>
            <strong>{counts.MID}</strong>
          </div>
          <div>
            <span>ATA</span>
            <strong>{counts.ATT}</strong>
          </div>
          <div>
            <span>{L('Média', 'Avg', 'Media')}</span>
            <strong>{avgOvr || '—'}</strong>
          </div>
        </div>
      </section>

      {counts.GOL === 0 && draft.picked.length >= 10 && (
        <p className="career-draft-alert" role="status">
          ⚠️ {L(
            'Você ainda não escolheu nenhum goleiro! Jogador de linha improvisado no gol fica limitado a OVR 18–30.',
            'You haven’t picked a goalkeeper yet! Outfield players improvised in goal drop to 18–30 OVR.',
            '¡Aún no elegiste portero! Un jugador de campo improvisado en el arco cae a 18–30 de OVR.',
          )}
        </p>
      )}

      {overWageCap && (
        <p className="career-draft-alert" role="status">
          💸 {L(
            'Folha acima do teto salarial! Você poderá concluir o draft, mas precisará vender jogadores para abrir espaço em novas contratações.',
            'Wage bill above cap! You can finish the draft, but you will need to sell players before signing anyone else.',
            '¡Salarios sobre el tope! Puedes terminar el draft, pero tendrás que vender antes de fichar.',
          )}
        </p>
      )}

      {!done ? (
        <section className="career-draft-board" aria-label={L('Opções da rodada', 'Round options', 'Opciones de la ronda')}>
          <div className="career-draft-board-top">
            <span>
              {L(
                `Faltam ${CAREER_DRAFT_TARGET - draft.picked.length} vagas no elenco`,
                `${CAREER_DRAFT_TARGET - draft.picked.length} squad spots remaining`,
                `Quedan ${CAREER_DRAFT_TARGET - draft.picked.length} plazas en la plantilla`,
              )}
            </span>
            <button
              type="button"
              className="btn ghost mini"
              disabled={draft.rerolls <= 0}
              onClick={onReroll}
            >
              🔄 {L(`Trocar opções (${draft.rerolls})`, `Reroll options (${draft.rerolls})`, `Cambiar opciones (${draft.rerolls})`)}
            </button>
          </div>

          <div className="career-draft-grid">
            {draft.options.map((player) => {
              const highUpside = player.potential - player.overall >= 6
              return (
                <article key={player.id} className="career-draft-card">
                  <div className="career-draft-card-top">
                    <div className="career-draft-pos-list">
                      {player.pos.map((pos) => (
                        <span key={pos} className={`career-draft-pos is-${sectorOf(player).toLowerCase()}`}>{pos}</span>
                      ))}
                    </div>
                    <div className="career-draft-ovr" title="Overall">
                      <span>OVR</span>
                      <strong>{player.overall}</strong>
                    </div>
                  </div>

                  <div className="career-draft-card-body">
                    <h2>{player.name}</h2>
                    <p className="career-draft-origin">{player.club} · {player.year}</p>
                    <div className="career-draft-meta">
                      <span>{player.age} {L('anos', 'yrs', 'años')}</span>
                      <span className={highUpside ? 'is-upside' : undefined}>
                        {L('Pot.', 'Pot.', 'Pot.')} {player.potential}{highUpside ? ' ★' : ''}
                      </span>
                      <span>{player.contractYears} {L('anos contr.', 'yr deal', 'años contr.')}</span>
                    </div>
                    <div className="career-draft-econ">
                      <div>
                        <small>{L('Salário/mês', 'Wage/mo', 'Salario/mes')}</small>
                        <strong>{money(player.monthlyWage)}</strong>
                      </div>
                      <div>
                        <small>{L('Passe estimado', 'Market value', 'Valor mercado')}</small>
                        <strong>{money(player.marketValue)}</strong>
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    className="btn green career-draft-pick-btn"
                    onClick={() => onPick(player.id)}
                  >
                    {L('Convocar para o elenco', 'Draft to squad', 'Sumar a la plantilla')} →
                  </button>
                </article>
              )
            })}
          </div>
        </section>
      ) : (
        <section className="career-draft-done">
          <div className="career-draft-done-box">
            <h2>{L('Elenco pronto para a temporada!', 'Squad ready for kick-off!', '¡Plantilla lista para la temporada!')}</h2>
            <p>
              {L(
                'Agora você comanda tudo de dentro da temporada: escale os 11 titulares e reservas no Vestiário, gerencie treinos, mande olheiros, suba jovens da base e negocie nas janelas de transferência.',
                'Now you run everything live inside the season: pick your starting XI and bench in the Locker Room, adjust training, send scouts, promote youth prospects, and trade in transfer windows.',
                'Ahora gestionas todo dentro de la temporada: arma el once y el banco en el Vestuario, ajusta entrenamientos, envía ojeadores, sube juveniles y negocia en los mercados.',
              )}
            </p>
            <button type="button" className="btn green" onClick={onFinish}>
              {L('Ir para o Vestiário e Iniciar Temporada', 'Enter Locker Room & Start Season', 'Ir al Vestuario e Iniciar Temporada')} →
            </button>
          </div>
        </section>
      )}

      {draft.picked.length > 0 && (
        <section className="career-draft-roster" aria-label={L('Jogadores escolhidos', 'Picked players', 'Jugadores elegidos')}>
          <h3>
            {L(
              `Elenco atual (${draft.picked.length}/${CAREER_DRAFT_TARGET})`,
              `Current squad (${draft.picked.length}/${CAREER_DRAFT_TARGET})`,
              `Plantilla actual (${draft.picked.length}/${CAREER_DRAFT_TARGET})`,
            )}
          </h3>
          <div className="career-draft-chips">
            {draft.picked.map((p, idx) => (
              <span key={p.id} className="career-draft-chip">
                <small>{idx + 1}.</small> <strong>{p.pos[0]}</strong> {p.name} <em>{p.overall}</em>
              </span>
            ))}
          </div>
        </section>
      )}
    </main>
  )
}
