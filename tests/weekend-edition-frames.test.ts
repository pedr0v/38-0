import {expect,it} from 'vitest'
import {multiplayerFrameClass,multiplayerFrameLabel,multiplayerMedalDescription,multiplayerMedalIcon,multiplayerPlayerFrameKey,multiplayerWeekendEditionMedal} from '../src/multiplayerMedals'
import {setLang} from '../src/i18n'
import {weekendEditionNumber} from '../src/weekendLeague'
it.each([1,2,3,4,5,6,7,8])('exposes distinct permanent FDS #%i frames to free players',edition=>{
 setLang('pt')
 const id=String(edition).padStart(3,'0')
 for(const tier of ['champion','participant']){
  const key=`weekend_${id}_${tier}`
  expect(multiplayerPlayerFrameKey({is_member:false,is_patron:false,equipped_frame_key:key})).toBe(key)
  expect(multiplayerFrameClass(key)).toContain(`is-weekend-${id}-${tier}-frame`)
  expect(multiplayerFrameClass(key)).toContain('is-weekend-edition-frame')
  expect(multiplayerFrameLabel(key)).toContain(`Liga FDS #${edition}`)
  expect(multiplayerMedalIcon(key)).toBe(`${tier==='champion'?'♛':'F'}${edition}`)
  expect(multiplayerMedalDescription(key)).not.toContain('temporada que abriu')
 }
 expect(multiplayerFrameClass('weekend_champion')).toBe('is-weekend-champion-frame')
})

it('keeps the first-edition copy and gives later editions their own number',()=>{
 setLang('pt')
 expect(multiplayerMedalDescription('weekend_001_participant')).toContain('primeira edição')
 expect(multiplayerMedalDescription('weekend_002_champion')).toContain('Liga FDS #2')
 expect(multiplayerWeekendEditionMedal('weekend_champion')).toBeNull()
 expect(multiplayerWeekendEditionMedal('weekend_02_champion')).toBeNull()
})

import { playerFrameClasses } from '../src/components/playerFrameClasses'
it.each(['001','002','003','004','005','006','007','008','010'].flatMap(edition=>[`weekend_${edition}_champion`,`weekend_${edition}_participant`]))('animates %s for members and Patrons, retaining free ownership',key=>{
 expect(playerFrameClasses(key,{isMember:true})).toContain('is-member-tuned')
 expect(playerFrameClasses(key,{isMember:false,isPatron:true})).toContain('is-member-tuned')
 expect(playerFrameClasses(key,{isMember:false,isPatron:false})).not.toContain('is-member-tuned')
})

import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
// A migration that awards an edition key without a palette shows a transparent border.
it.each([1,2,3,4,5,6,7,8])('gives the FDS #%i frames a palette and a seat icon',edition=>{
 const css=readFileSync(resolve(__dirname,'../src/index.css'),'utf8')
 const id=String(edition).padStart(3,'0')
 for(const tier of ['champion','participant']){
  const block=new RegExp(`\\.multiplayer-medal\\.is-member-tuned\\.is-weekend-${id}-${tier}-frame\\{([^}]*)\\}`).exec(css)?.[1]??''
  expect(block).toContain('--art-paint:')
  expect(block).toContain('--art-fill:url(')
  expect(block).toContain('--art-text:#')
  expect(css).toContain(`.is-weekend-${id}-${tier}-frame .player-seat-frame-icon{`)
 }
})

// The settlement gives every edition its frames, so a key can exist before its palette does. Such
// an edition (FDS #10 here) wears the default palette of the edition frames, never a blank frame.
it('gives an edition without a palette of its own the default palette and seals',()=>{
 setLang('pt')
 const css=readFileSync(resolve(__dirname,'../src/index.css'),'utf8')
 expect(css).not.toContain('is-weekend-010-')
 for(const tier of ['champion','participant']){
  const key=`weekend_010_${tier}`
  expect(multiplayerPlayerFrameKey({is_member:false,is_patron:false,equipped_frame_key:key})).toBe(key)
  expect(multiplayerFrameClass(key).split(' ')).toEqual(['is-art-frame','is-weekend-edition-frame',`is-weekend-edition-${tier}-frame`,`is-weekend-010-${tier}-frame`])
  expect(multiplayerFrameLabel(key)).toContain('Liga FDS #10')
  expect(multiplayerMedalIcon(key)).toBe(`${tier==='champion'?'♛':'F'}10`)
  expect(multiplayerMedalDescription(key)).toContain('Liga FDS #10')
  const block=new RegExp(`\\.multiplayer-medal\\.is-member-tuned\\.is-weekend-edition-${tier}-frame\\{([^}]*)\\}`).exec(css)?.[1]??''
  expect(block).toContain('--art-paint:')
  expect(block).toContain('--art-fill:url(')
  expect(block).toContain('--art-text:#')
  expect(css).toContain(`.is-weekend-edition-${tier}-frame .player-seat-frame-icon{`)
  // The default rules weigh the same as the rules of an edition, so they must come first.
  expect(css.indexOf(`.multiplayer-medal.is-member-tuned.is-weekend-edition-${tier}-frame{`)).toBeLessThan(css.indexOf(`.multiplayer-medal.is-member-tuned.is-weekend-001-${tier}-frame{`))
  expect(css.indexOf(`.is-weekend-edition-${tier}-frame .player-seat-frame-icon{`)).toBeLessThan(css.indexOf(`.is-weekend-001-${tier}-frame .player-seat-frame-icon{`))
 }
})

// The settlement names the frames of an edition from its event id, weekend-YYYYMMDD of its Friday
// (weekend_edition_code, 0190). That must be the number the lobby shows for the edition, from its
// opening on that Friday at 08:00, Brasília. supabase/tests/weekend-league.sql holds the same Fridays.
it.each([['20261009',2],['20261016',3],['20261023',4],['20261030',5],['20261106',6],['20261113',7],['20261120',8],['20261127',9],['20261204',10],['20270101',14],['20280929',105]] as const)('numbers the edition that opens on Friday %s as FDS #%i, like its frames',(friday,edition)=>{
 const opening=`${friday.slice(0,4)}-${friday.slice(4,6)}-${friday.slice(6)}T11:00:00.000Z`
 expect(new Date(opening).getUTCDay()).toBe(5)
 expect(weekendEditionNumber(opening)).toBe(edition)
 const key=`weekend_${String(edition).padStart(3,'0')}_champion`
 expect(multiplayerWeekendEditionMedal(key)?.edition).toBe(edition)
 expect(multiplayerMedalIcon(key)).toBe(`♛${edition}`)
})

// The generic champion award names no edition. It once fell through to the Classic Era text.
it.each([['pt','Campeão geral de uma edição da Liga do Fim de Semana. Uma conquista única, para sempre.'],['en','Overall champion of a Weekend League edition. A unique achievement, forever.'],['es','Campeón general de una edición de la Liga del Fin de Semana. Un logro único, para siempre.']] as const)('describes the generic Weekend League champion award (%s)',(lang,text)=>{
 setLang(lang)
 expect(multiplayerMedalDescription('weekend_champion')).toBe(text)
 setLang('pt')
})

// FDS #9, the FdS edição Black (0181): black and gold, with the FDS BLACK plaque.
it('draws the FdS edição Black frames with their own theme and copy',()=>{
 setLang('pt')
 for(const tier of ['champion','participant'] as const){
  const key=`weekend_009_${tier}`
  expect(multiplayerWeekendEditionMedal(key)).toEqual({edition:9,tier,theme:'black'})
  expect(multiplayerPlayerFrameKey({is_member:false,is_patron:false,equipped_frame_key:key})).toBe(key)
  expect(multiplayerFrameClass(key)).toContain(`is-weekend-009-${tier}-frame`)
  expect(multiplayerFrameClass(key)).toContain('is-weekend-black-frame')
  expect(multiplayerMedalIcon(key)).toBe(`${tier==='champion'?'♛':'F'}9`)
  expect(playerFrameClasses(key,{isMember:true})).toContain('is-member-tuned')
  expect(playerFrameClasses(key,{isMember:false,isPatron:false})).not.toContain('is-member-tuned')
 }
 expect(multiplayerFrameLabel('weekend_009_champion')).toBe('Campeão · FdS edição Black')
 expect(multiplayerFrameLabel('weekend_009_participant')).toBe('Participante · FdS edição Black')
 expect(multiplayerMedalDescription('weekend_009_champion')).toContain('pontos em dobro')
 setLang('en')
 expect(multiplayerFrameLabel('weekend_009_champion')).toBe('Champion · Weekend League Black edition')
 setLang('es')
 expect(multiplayerFrameLabel('weekend_009_participant')).toBe('Participante · FdS edición Black')
 setLang('pt')
 // The regular editions keep their copy and no theme; Black 26 (black_2026) is not an FDS frame.
 expect(multiplayerWeekendEditionMedal('weekend_004_champion')?.theme).toBeNull()
 expect(multiplayerFrameClass('weekend_004_champion')).not.toContain('is-weekend-black-frame')
 expect(multiplayerWeekendEditionMedal('black_2026')).toBeNull()
})
it('gives the FdS edição Black frames a palette, seat icons and the FDS BLACK plaque',()=>{
 const css=readFileSync(resolve(__dirname,'../src/index.css'),'utf8')
 for(const tier of ['champion','participant']){
  const block=new RegExp(`\\.multiplayer-medal\\.is-member-tuned\\.is-weekend-009-${tier}-frame\\{([^}]*)\\}`).exec(css)?.[1]??''
  expect(block).toContain('--art-paint:')
  expect(block).toContain('--art-fill:url(')
  expect(block).toContain('--art-text:#')
  expect(css).toContain(`.is-weekend-009-${tier}-frame .player-seat-frame-icon{`)
 }
 expect(css).toMatch(/\.player-seat\.is-weekend-black-frame \.player-seat-frame-icon::after,\s*\.multiplayer-medal\.is-weekend-black-frame \.multiplayer-medal-icon::after,\s*\.player-actions-profile-frame\.has-equipped-frame\.is-weekend-black-frame::after\{\s*content:"FDS BLACK"/)
})
