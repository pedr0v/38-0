import { ClubProfileIdentity } from './ClubProfileIdentity'
import { Fragment, useEffect, useId, useRef, useState } from 'react'
import { useAuth } from '../authContext'
import { CLUB_ENTRANCES, CLUB_KITS, CLUB_PITCHES, CLUB_SHAPES, CLUB_TITLES, normalizeClubIdentity, type ClubIdentity } from '../clubIdentity'
import { clubKitLabel, clubKitSectionLabel, clubKitToSave } from '../clubKit'
import { entranceLabels } from '../clubEntrance'
import { saveClubProfile, type ClubProfile } from '../clubProfile'
import { NAME_NOT_ALLOWED, isDisplayNameNotAllowed, isNameNotAllowed } from '../nameFilter'
import { isNameNotAllowedError, nameNotAllowedMessage } from '../nameNotAllowed'
import { sanitizeDisplayName } from '../profanity'
import { MULTIPLAYER_PROFILE_THEME_META, type MultiplayerProfileTheme } from '../multiplayerProfile'
import { MULTIPLAYER_PATRON_FRAMES, multiplayerFrameLabel, multiplayerMedalAwardLabel, multiplayerMedalIcon, type MultiplayerMedalAward } from '../multiplayerMedals'
import { L } from '../i18n'
import { confirmThen } from '../confirm'
import { trackEvent } from '../analytics'
import { PATRON_CLUB_KITS_SURFACE, PATRON_CUSTOMIZER_LOCK_SURFACE, PATRON_SEASON_FRAMES_SURFACE, patronCallAvailable, patronCallLabel, type PatronCustomizerSurface } from '../patronOffer'
import { fetchPatronSeasonFrameWindow, patronSeasonFrameName, patronSeasonFramesMissing, type PatronSeasonFrameWindow } from '../patronSeasonFrames'
import { PlayerFrame } from './PlayerFrame'
import { MembershipBadge } from './MembershipBadge'
import { ClubArrival, ClubCrest, ClubStadium } from './ClubIdentity'
import { clubPitchStyle, clubStyle } from './clubStyles'
import { clubTitle } from '../clubTitle'
import { ClubPicker } from './ClubPicker'
import { ClubKit } from './ClubKit'
import { MultiplayerMedalGallery } from './MultiplayerMedalGallery'
import { revealFocusedAction } from '../revealFocusedAction'
import { useSectionSpy } from '../useSectionSpy'
import './ClubCustomizer.css'

interface Props {
  profile: ClubProfile; medals: MultiplayerMedalAward[]; onBack: () => void; onSaved: (profile: ClubProfile) => void
  /**
   * Opens the Patrono section of the plans page for the call that was tapped. Without it the editor
   * shows no call: the Patrono lock keeps its message only, the frames of the season their note.
   */
  onPatronOffer?: (surface: PatronCustomizerSurface) => void
}
type LockTier = 'member' | 'patron' | 'earned'
/** The fieldset a locked option belongs to; the frames of the season are a group of their own in the frame fieldset. */
type LockSection = 'frame' | 'season_frame' | 'crest' | 'kit' | 'stadium' | 'theme' | 'title' | 'entrance'
function initialDraft(profile: ClubProfile, medals: MultiplayerMedalAward[]) {
  const medal = medals.find(m => m.medalKey === profile.equippedFrameKey)
  return { name: profile.displayName, slug: profile.slug || '', bio: profile.bio || '', theme: profile.theme,
    identity: normalizeClubIdentity(profile.identity),
    frame: profile.equippedFrameKey === 'none' ? 'none' : medal ? `medal:${medal.id}` : profile.equippedFrameKey || 'none',
    medalId: medals.find(m => m.medalKey === profile.identity.featuredMedalKey)?.id ?? null as string | null }
}
// A save that changes the profile link rewrites the URL. The profile screen then reloads and mounts
// a new editor, which would lose the success note. The note lives here, outside the instance, for a
// few seconds, and the next editor for the same link shows it again.
const SAVED_NOTICE_MS = 15_000
let savedNotice: { slug: string; at: number } | null = null
function hasSavedNotice(slug: string | null): boolean {
  if (!savedNotice || Date.now() - savedNotice.at > SAVED_NOTICE_MS) { savedNotice = null; return false }
  return !!slug && savedNotice.slug === slug
}
const savedMessage = () => L('Tudo salvo!','All saved!','¡Todo guardado!')
const shapeLabels = () => [L('Escudo','Shield','Escudo'),L('Redondo','Round','Redondo'),L('Losango','Diamond','Rombo'),L('Flâmula','Pennant','Banderín')]
const pitchLabels = () => [L('Listrado','Striped','Rayado'),L('Xadrez','Checkered','Cuadros'),L('Liso','Plain','Liso'),L('Círculos','Circles','Círculos')]
const themeLabels = () => [L('Clássico','Classic','Clásico'),L('Estádio','Stadium','Estadio'),L('Meia-noite','Midnight','Medianoche'),L('Ouro','Gold','Oro'),'Neon','Aurora']

const PRIMARY_PALETTE=['#245b3d','#8a302b','#253d66','#24221e','#956d25','#694776']
const SECONDARY_PALETTE=['#f4ecd3','#ffffff','#e8ba43','#c0c8ca','#96b2d1','#e6a8a2']
// One color of the crest or of the kit: the browser's picker and a few swatches.
function ClubColorField({label,palette,value,disabled,onChange}:{label:string;palette:string[];value:string;disabled:boolean;onChange:(color:string)=>void}) {
  return <label>{label}<input type="color" aria-label={label} value={value} disabled={disabled} onChange={e=>onChange(e.target.value.toLowerCase())}/><span className="club-color-swatches">{palette.map(color=><button type="button" key={color} aria-label={`${label} ${color}`} aria-pressed={value===color} disabled={disabled} style={{background:color}} onClick={()=>onChange(color)}/>)}</span></label>
}

export function ClubCustomizer({profile,medals,onBack,onSaved,onPatronOffer}: Props) {
  const auth = useAuth()
  const [saved,setSaved] = useState(() => ({...initialDraft(profile,medals), favoriteClub: auth.favoriteClub}))
  const [draft,setDraft] = useState(saved)
  const [busy,setBusy] = useState(false)
  // The save-bar message. A tap on a Patrono lock also notes its section: the call for the tier sits
  // next to that message and leaves with it, because every other message replaces the whole note.
  const [note,setNote] = useState<{text:string;patronLock?:LockSection}>(() => ({text: hasSavedNotice(profile.slug) ? savedMessage() : ''}))
  const message = note.text
  const setMessage = (text:string) => setNote({text})
  // The save-bar message describes the call for the Patrono tier that sits beside it.
  const statusId = useId()
  const [visitor,setVisitor] = useState(false)
  const [entry,setEntry] = useState(false)
  // The season in progress and its Patrono frames, by the server's calendar (0218). Until it answers,
  // or when it cannot, the editor shows only the season frames the account owns (among its medals).
  const [seasonWindow,setSeasonWindow] = useState<PatronSeasonFrameWindow|null>(null)
  useEffect(() => { let live=true; void fetchPatronSeasonFrameWindow().then(w=>{if(live)setSeasonWindow(w)}); return ()=>{live=false} },[])
  const member = profile.isMember || profile.isPatron
  const patron = profile.isPatron
  const dirty = JSON.stringify(draft)!==JSON.stringify(saved)
  // A locked kit stays the stored one in the preview and in the payload, whatever the draft holds.
  const c = { ...draft.identity, pitch: patron ? draft.identity.pitch : 'plain' as const, ...clubKitToSave(draft.identity, saved.identity, patron) }
  const frame = draft.frame.startsWith('medal:') ? medals.find(m=>`medal:${m.id}`===draft.frame)?.medalKey ?? null : draft.frame === 'none' ? null : draft.frame
  const medal = medals.find(m=>m.id===draft.medalId)
  useEffect(() => { if (!entry) return; const t=window.setTimeout(()=>setEntry(false),2800); return ()=>window.clearTimeout(t) },[entry])
  // Restart the entrance from its first frame. Phones hide the "Testar entrada" button with the preview
  // head, so choosing an entrance plays it too.
  const playEntry = () => { setEntry(false); requestAnimationFrame(() => setEntry(true)) }
  useEffect(() => {
    if (!dirty) return
    const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue=''}
    window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn)
  },[dirty])
  const change=<K extends keyof ClubIdentity>(key:K,value:ClubIdentity[K])=>setDraft(d=>({...d,identity:{...d.identity,[key]:value}}))
  const lockMessage=(tier:LockTier)=>tier==='earned'?L('Conquiste esta opção jogando.','Earn this option by playing.','Consigue esta opción jugando.'):tier==='patron'?L('Esta opção é exclusiva para Patronos.','This option is exclusive to Patrons.','Esta opción es exclusiva de Patronos.'):L('Esta opção é exclusiva para membros.','This option is exclusive to members.','Esta opción es exclusiva de miembros.')
  const locked=(tier:LockTier,section:LockSection)=>{
    // `lock_section`, not `section`: in the membership events `section` is a section of the plans page.
    trackEvent('profile_lock_tapped',{tier,lock_section:section})
    setNote({text:lockMessage(tier),patronLock:tier==='patron'?section:undefined})
  }
  const choose=(disabled:boolean,action:()=>void,section:LockSection,tier:LockTier='member')=>disabled?locked(tier,section):action()
  // The rules of the server (the profile-name function and the trigger on profiles), on each text
  // as it was typed and before any request: the nick is stored without its symbols, so "p0rr@"
  // has to be read here. A text the profile already has is not judged.
  const refusedText=()=>{
    const nick=draft.name.trim()
    if(draft.name!==saved.name&&isDisplayNameNotAllowed(nick,sanitizeDisplayName(nick).slice(0,24))) return nameNotAllowedMessage()
    for(const field of ['clubName','initials','stadium'] as const){
      if(c[field]!==saved.identity[field]&&isNameNotAllowed(c[field])) return nameNotAllowedMessage(`${NAME_NOT_ALLOWED}:${field}`)
    }
    return null
  }
  const save=async()=>{
    if (busy || !dirty) return
    const refused=refusedText()
    if(refused){setMessage(refused);return}
    setBusy(true);setMessage('')
    // The name service keeps its profanity filter and cooldown.
    // Name and cosmetic saves are separate. Report partial success.
    let nameSaved=false
    try {
      if(draft.name!==saved.name){
        const r=await auth.updateDisplayName(draft.name.trim())
        if(!r.ok){setMessage(r.error==='display-name-cooldown'?L('Aguarde o prazo para trocar o nick.','Wait before changing your nickname.','Espera el plazo para cambiar el nick.'):isNameNotAllowedError(r.error)?nameNotAllowedMessage():L('Não foi possível salvar esse nick. Verifique o nome e tente novamente.','Could not save that nickname. Check it and try again.','No se pudo guardar ese nick. Revísalo e inténtalo de nuevo.'));return}
        nameSaved=true;setSaved(s=>({...s,name:draft.name.trim()}))
      }
      const result=await saveClubProfile({...draft, identity:c})
      if(!result.ok){
        const detail=isNameNotAllowedError(result.error)?nameNotAllowedMessage(result.error):result.error.includes('slug-taken')?L('Esse link já está em uso.','That link is already taken.','Ese enlace ya está en uso.'):result.error.includes('only')?L('Seu plano não permite essa opção.','Your plan does not include that option.','Tu plan no incluye esa opción.'):L('Não foi possível salvar. Suas alterações continuam na prévia.','Could not save. Your changes remain in the preview.','No se pudo guardar. Tus cambios siguen en la vista previa.')
        setMessage((nameSaved?L('Nick salvo. ','Nickname saved. ','Nick guardado. '):'')+detail);return
      }
      if (draft.favoriteClub !== saved.favoriteClub) {
        const favorite = await auth.setFavoriteClub(draft.favoriteClub)
        if (!favorite.ok) {
          const partial = {...initialDraft(result.profile,medals), favoriteClub: saved.favoriteClub}
          setSaved(partial); setMessage(L('Perfil salvo. Não foi possível salvar o time do coração. Tente novamente.','Profile saved. Could not save your favorite club. Try again.','Perfil guardado. No se pudo guardar tu equipo favorito. Inténtalo de nuevo.')); return
        }
      }
      const next={...initialDraft(result.profile,medals), favoriteClub: draft.favoriteClub};setSaved(next);setDraft(next)
      savedNotice=result.profile.slug&&result.profile.slug!==profile.slug?{slug:result.profile.slug,at:Date.now()}:null
      onSaved(result.profile)
      setMessage(savedMessage())
    } catch { setMessage(L('Não foi possível concluir. Verifique sua conexão e tente novamente.','Could not finish. Check your connection and try again.','No se pudo completar. Revisa tu conexión e inténtalo de nuevo.')) } finally {setBusy(false)}
  }
  // Leaving the editor drops the draft, so every way out asks first.
  const leave=(go:()=>void)=>{
    if(!dirty){go();return}
    confirmThen({title:L('Descartar as alterações não salvas?','Discard unsaved changes?','¿Descartar los cambios sin guardar?'),confirmLabel:L('Descartar','Discard','Descartar'),cancelLabel:L('Continuar editando','Keep editing','Seguir editando'),danger:true,surface:'club_customizer'},go)
  }
  const back=()=>leave(onBack)
  // The way to the Patrono tier from this editor, one for every call of it: only for an account that
  // is not a Patrono, where the plans page has a Patrono section to land on.
  const patronCall=onPatronOffer&&patronCallAvailable(auth)?onPatronOffer:null
  // The call beside the Patrono lock message, with the section of the lock that was tapped.
  const patronOffer=note.patronLock&&patronCall?{section:note.patronLock,open:patronCall}:null
  const seePatron=(open:NonNullable<typeof patronCall>,surface:PatronCustomizerSurface,section:LockSection)=>{
    trackEvent('membership_cta_clicked',{surface,action:'see_patron',lock_section:section})
    leave(()=>open(surface))
  }
  // The frames of the season in progress that the account does not own: locked, with the PATRONO
  // badge. An owned one is a medal and sits with the earned frames above. Their call sits under them,
  // so a tap on one is counted as a lock tap and says what the frame is, with no second call beside
  // the message.
  const seasonMissing=patronSeasonFramesMissing(seasonWindow,medals.map(m=>m.medalKey))
  const seasonLocked=()=>{
    trackEvent('profile_lock_tapped',{tier:'patron',lock_section:'season_frame'})
    setMessage(L(`Moldura da Temporada ${seasonWindow?.seasonNumber}: exclusiva de quem é Patrono durante a temporada.`,`Season ${seasonWindow?.seasonNumber} frame: only for those who are Patrons during the season.`,`Marco de la Temporada ${seasonWindow?.seasonNumber}: exclusivo de quien es Patrono durante la temporada.`))
  }
  const sectionTabs=useRef<HTMLElement>(null)
  const sections=[['identity',L('Identidade','Identity','Identidad')],['frame',L('Moldura','Frame','Marco')],['crest',L('Escudo','Crest','Escudo')],['kit',clubKitSectionLabel()],['stadium',L('Estádio','Stadium','Estadio')],['theme',L('Tema','Theme','Tema')],['title',L('Título','Title','Título')],['entrance',L('Entrada','Entrance','Entrada')],['medal',L('Medalha','Medal','Medalla')]]
  const [activeSection,chooseSection]=useSectionSpy(sectionTabs,sections.map(([id])=>id),'club-')
  const tag=(text:string)=>text.includes('PATRON')?<MembershipBadge tier="patron" className="club-tier-tag" label={text}/>:<span className="club-tier-tag">{text}</span>
  const preview=<>
    <div className="club-preview-head"><h2>{L('Prévia ao vivo','Live preview','Vista previa')}</h2><button type="button" className="btn mini" disabled={c.entrance==='none'} onClick={playEntry}>▶ {L('Testar entrada','Test entrance','Probar entrada')}</button></div>
    <p className="kicker">1 · {L('No card da sala','In the room card','En la tarjeta de sala')}</p>
    <PlayerFrame className="club-room-preview" frameKey={frame} medalKey={medal?.medalKey} isMember={member} isPatron={patron}>
      <ClubCrest identity={c} name={draft.name}/><div><strong>{draft.name}</strong><span className="club-player-title">{clubTitle(c.title)}</span></div><small>✓ {L('PRONTO','READY','LISTO')}</small>
      <div className="club-preview-footer"><span>{c.clubName||draft.name}</span><span>{medal?`${multiplayerMedalIcon(medal.medalKey)} ${multiplayerMedalAwardLabel(medal)}`:'—'}</span></div>
    </PlayerFrame>
    <p className="kicker">2 · {L('Na transmissão','In the broadcast','En la transmisión')}</p>
    <section className="club-broadcast-preview" style={clubPitchStyle(c)}><ClubStadium identity={c} transparent/><div><ClubCrest identity={c} name={draft.name}/><strong>{c.clubName||draft.name}</strong><b>2 × 1</b><span>{L('Adversário','Opponent','Rival')}</span></div><small>{L('Exemplo de placar · sem efeito no jogo','Example score · no gameplay effect','Marcador de ejemplo · sin efecto en el juego')}</small></section>
    <p className="kicker">3 · {L('Perfil público','Public profile','Perfil público')}</p>
    <section className={`club-public-preview is-theme-${draft.theme}`}><ClubProfileIdentity identity={c} displayName={draft.name} slug={draft.slug} frameKey={frame} medalKey={medal?.medalKey} isMember={member} isPatron={patron}/><p>{draft.bio}</p><div className="club-preview-stats">{[[L('POSIÇÃO','RANK','POSICIÓN'),profile.currentSeason?`#${profile.currentSeason.rank}`:'—'],[L('PONTOS','POINTS','PUNTOS'),profile.currentSeason?.totalPoints??0],[L('TÍTULOS','TITLES','TÍTULOS'),profile.currentSeason?.titles??0],[L('SALAS','ROOMS','SALAS'),profile.currentSeason?.roomsPlayed??0]].map(([label,value])=><span key={label}><small>{label}</small><strong>{value}</strong></span>)}</div></section>
  </>
  return <main className={`club-customizer ${visitor?'is-visitor':''}`} style={clubStyle(c)}>
    <header className="club-customizer-header" data-focus-clearance=""><button className="btn mini ghost" onClick={back}>← {L('Voltar','Back','Volver')}</button><span>{profile.slug?`38zero.com.br/multi/user/${profile.slug}`:L('Seu perfil','Your profile','Tu perfil')}</span><button className="btn mini ghost" onClick={()=>setVisitor(!visitor)}>{visitor?L('Voltar a customizar','Back to editing','Volver a personalizar'):L('Ver como visitante','View as visitor','Ver como visitante')}</button></header>
    <div className="club-customizer-layout"><aside className="club-preview">{preview}</aside>
    {!visitor&&<section className="club-controls" data-focus-clearance="" aria-label={L('Customizar perfil','Customize profile','Personalizar perfil')}>
      <header><h1>{L('Customizar','Customize','Personalizar')}</h1>{tag(patron?'💠 PATRONO':member?L('★ MEMBRO','★ MEMBER','★ MIEMBRO'):L('GRÁTIS','FREE','GRATIS'))}</header>
      <nav ref={sectionTabs} className="club-section-tabs" aria-label={L('Seções do perfil','Profile sections','Secciones del perfil')} onFocus={revealFocusedAction}>{sections.map(([id,label])=><button type="button" key={id} data-section={id} aria-pressed={activeSection===id} onClick={()=>chooseSection(id)}>{label}</button>)}</nav>
      <fieldset disabled={busy} id="club-identity"><legend>{L('Identidade','Identity','Identidad')}</legend>{tag(L('GRÁTIS','FREE','GRATIS'))}<div className="club-fields"><label>Nick<input value={draft.name} maxLength={24} onChange={e=>setDraft(d=>({...d,name:e.target.value}))}/></label><label>{L('Nome do clube','Club name','Nombre del club')}<input value={c.clubName} maxLength={32} onChange={e=>change('clubName',e.target.value)}/></label><label>{L('Link do perfil','Profile link','Enlace del perfil')}<input value={draft.slug} maxLength={48} onChange={e=>setDraft(d=>({...d,slug:e.target.value.toLowerCase().replace(/[^a-z0-9-]/g,'')}))}/></label></div><label>Bio · {draft.bio.length}/160<textarea value={draft.bio} maxLength={160} rows={3} onChange={e=>setDraft(d=>({...d,bio:e.target.value}))}/></label><ClubPicker key={saved.favoriteClub ?? 'none'} value={draft.favoriteClub} onChange={favoriteClub=>setDraft(d=>({...d,favoriteClub}))} label={L('Time do coração','Favorite club','Equipo del corazón')} disabled={busy}/>{draft.favoriteClub&&<button type="button" className="btn mini ghost" onClick={()=>setDraft(d=>({...d,favoriteClub:null}))}>{L('Remover time','Remove club','Quitar equipo')}</button>}</fieldset>
      <fieldset disabled={busy} id="club-frame"><legend>{L('Moldura','Frame','Marco')}</legend><p>{L('Seu estilo no card, no ranking e no perfil.','Your style on cards, rankings and your profile.','Tu estilo en tarjetas, rankings y perfil.')}</p><div className="club-options club-frame-options">{[{key:'none',label:L('Sem moldura','No frame','Sin marco'),locked:false},{key:'member',label:L('Membro','Member','Miembro'),locked:!member},...medals.map(m=>({key:`medal:${m.id}`,label:multiplayerMedalAwardLabel(m),locked:false})),...MULTIPLAYER_PATRON_FRAMES.map(f=>({key:f.key,label:multiplayerFrameLabel(f.key),locked:!patron}))].map((f,index)=><Fragment key={f.key}>{(index===0||f.key===MULTIPLAYER_PATRON_FRAMES[0].key)&&<p className="club-option-category">{index===0?L('CONQUISTADAS E DE MEMBRO','EARNED AND MEMBER','CONSEGUIDOS Y DE MIEMBRO'):<MembershipBadge tier="patron"/>}</p>}<button type="button" aria-pressed={draft.frame===f.key} aria-disabled={f.locked} onClick={()=>choose(f.locked,()=>setDraft(d=>({...d,frame:f.key})),'frame',f.key.startsWith('patron_')?'patron':'member')}><PlayerFrame frameKey={f.key==='none'?null:f.key.startsWith('medal:')?medals.find(m=>`medal:${m.id}`===f.key)?.medalKey??null:f.key} isMember={member} isPatron={patron}><span>{draft.name.slice(0,2)}</span></PlayerFrame><span>{f.label}</span>{f.locked&&(f.key.startsWith('patron_')?<MembershipBadge tier="patron" className="club-option-lock"/>:<small>{L('MEMBRO','MEMBER','MIEMBRO')}</small>)}</button></Fragment>)}</div>
        {seasonMissing.length>0&&seasonWindow&&<div className="club-options club-frame-options club-season-frames" aria-label={L(`Molduras da Temporada ${seasonWindow.seasonNumber}`,`Season ${seasonWindow.seasonNumber} frames`,`Marcos de la Temporada ${seasonWindow.seasonNumber}`)}>
          <p className="club-option-category"><MembershipBadge tier="patron" label={L(`PATRONO · TEMPORADA ${seasonWindow.seasonNumber}`,`PATRON · SEASON ${seasonWindow.seasonNumber}`,`PATRONO · TEMPORADA ${seasonWindow.seasonNumber}`)}/></p>
          {seasonMissing.map(f=><button type="button" key={f.key} aria-disabled onClick={seasonLocked}><PlayerFrame frameKey={f.key} isMember={member} isPatron={patron}><span>{draft.name.slice(0,2)}</span></PlayerFrame><span>{patronSeasonFrameName(f.key)}</span><MembershipBadge tier="patron" className="club-option-lock"/></button>)}
          <p className="club-season-frames-note">{patron
            ? L('Chegam à sua conta como Patrono desta temporada.','They reach your account as a Patron this season.','Llegan a tu cuenta como Patrono de esta temporada.')
            : L(`Exclusivas de quem é Patrono durante a Temporada ${seasonWindow.seasonNumber}. Depois, ficam com você.`,`Only for those who are Patrons during Season ${seasonWindow.seasonNumber}. Then they stay with you.`,`Exclusivos de quien es Patrono durante la Temporada ${seasonWindow.seasonNumber}. Después, se quedan contigo.`)}
            {!patron&&patronCall&&<button type="button" className="club-season-frames-call" onClick={()=>seePatron(patronCall,PATRON_SEASON_FRAMES_SURFACE,'season_frame')}>{patronCallLabel()}</button>}</p>
        </div>}
      </fieldset>
      <fieldset disabled={busy} id="club-crest"><legend>{L('Escudo e cores','Crest and colors','Escudo y colores')}</legend>{tag('PATRONO')}<p>{L('O escudo substitui o avatar na sala, no placar e no perfil.','Your crest appears in rooms, scoreboards and your profile.','Tu escudo aparece en salas, marcadores y perfil.')}</p><label>{L('Sigla','Initials','Sigla')}<input value={c.initials} maxLength={4} disabled={!patron} onChange={e=>change('initials',e.target.value.toUpperCase())}/></label><div className="club-options">{CLUB_SHAPES.map((shape,i)=><button type="button" key={shape} aria-pressed={c.shape===shape} aria-disabled={!patron} onClick={()=>choose(!patron,()=>change('shape',shape),'crest','patron')}><ClubCrest identity={{...c,shape}} name={draft.name}/>{shapeLabels()[i]}</button>)}</div><div className="club-color-fields"><ClubColorField label={L('Cor principal','Primary color','Color principal')} palette={PRIMARY_PALETTE} value={c.primary} disabled={!patron} onChange={color=>change('primary',color)}/><ClubColorField label={L('Cor secundária','Secondary color','Color secundario')} palette={SECONDARY_PALETTE} value={c.secondary} disabled={!patron} onChange={color=>change('secondary',color)}/></div></fieldset>
      <fieldset disabled={busy} id="club-kit"><legend>{clubKitSectionLabel()}</legend><MembershipBadge tier="patron" className="club-tier-tag"/>{patron?<p>{L('Aparece no seu perfil público e na sua ficha da sala, ao lado do escudo.','Shows on your public profile and your room card, next to your crest.','Aparece en tu perfil público y en tu ficha de la sala, junto al escudo.')}</p>:<div className="club-kit-lock"><p>{L('Escolha a camisa e as cores do seu clube.','Pick your club\'s shirt and its colors.','Elige la camiseta y los colores de tu club.')}</p>{patronCall&&<button type="button" className="btn mini green" onClick={()=>seePatron(patronCall,PATRON_CLUB_KITS_SURFACE,'kit')}>{patronCallLabel()}</button>}</div>}<div className="club-options club-kit-options" role="radiogroup" aria-label={L('Modelo da camisa','Shirt design','Modelo de la camiseta')} onKeyDown={e=>{const step=e.key==='ArrowRight'||e.key==='ArrowDown'?1:e.key==='ArrowLeft'||e.key==='ArrowUp'?-1:0;if(!step)return;e.preventDefault();const next=CLUB_KITS[(CLUB_KITS.indexOf(c.kit)+step+CLUB_KITS.length)%CLUB_KITS.length];if(patron)change('kit',next);(e.currentTarget.querySelector(`[data-kit="${next}"]`) as HTMLElement|null)?.focus()}}>{CLUB_KITS.map(kit=><button type="button" role="radio" key={kit} data-kit={kit} aria-checked={c.kit===kit} aria-disabled={!patron} tabIndex={c.kit===kit?0:-1} onClick={()=>choose(!patron,()=>change('kit',kit),'kit','patron')}><ClubKit kit={kit} primary={c.kitPrimary} secondary={c.kitSecondary} size={44} decorative/>{clubKitLabel(kit)}</button>)}</div><div className="club-color-fields"><ClubColorField label={L('Cor da camisa','Shirt color','Color de la camiseta')} palette={PRIMARY_PALETTE} value={c.kitPrimary} disabled={!patron} onChange={color=>change('kitPrimary',color)}/><ClubColorField label={L('Cor do detalhe','Pattern color','Color del detalle')} palette={SECONDARY_PALETTE} value={c.kitSecondary} disabled={!patron} onChange={color=>change('kitSecondary',color)}/></div></fieldset>
      <fieldset disabled={busy} id="club-stadium"><legend>{L('Estádio','Stadium','Estadio')}</legend>{tag('PATRONO')}<p>{L('Aparece na transmissão quando você é o mandante.','Appears in broadcasts when you are the home team.','Aparece en la transmisión cuando juegas de local.')}</p><label>{L('Nome do estádio','Stadium name','Nombre del estadio')}<input value={c.stadium} maxLength={40} disabled={!patron} onChange={e=>change('stadium',e.target.value)}/></label><div className="club-options">{CLUB_PITCHES.map((pitch,i)=><button type="button" key={pitch} aria-disabled={!patron} aria-pressed={c.pitch===pitch} onClick={()=>choose(!patron,()=>change('pitch',pitch),'stadium','patron')}><ClubStadium identity={{...c,pitch,stadium:pitchLabels()[i]}}/></button>)}</div></fieldset>
      <fieldset disabled={busy} id="club-theme"><legend>{L('Tema do perfil','Profile theme','Tema del perfil')}</legend><div className="club-options">{MULTIPLAYER_PROFILE_THEME_META.map((theme,i)=><button type="button" className={`club-theme-choice is-theme-${theme.key}`} key={theme.key} aria-pressed={draft.theme===theme.key} aria-disabled={theme.memberOnly&&!member} onClick={()=>choose(theme.memberOnly&&!member,()=>setDraft(d=>({...d,theme:theme.key as MultiplayerProfileTheme})),'theme')}>{themeLabels()[i]}{theme.memberOnly&&<small>★ {L('animado','animated','animado')}</small>}</button>)}</div></fieldset>
      <fieldset disabled={busy} id="club-title"><legend>{L('Título','Title','Título')}</legend><div className="club-options">{CLUB_TITLES.map(title=>{const tier=title==='passport_master'?'earned':title==='legend'||title==='founder'?'patron':'member';const disabled=tier==='earned'?!profile.earnedTitles.includes(title):tier==='patron'?!patron:title!=='coach'&&!member;return <button type="button" key={title} aria-pressed={c.title===title} aria-disabled={disabled} onClick={()=>choose(disabled,()=>change('title',title),'title',tier)}>{clubTitle(title)}{disabled&&(tier==='patron'?<MembershipBadge tier="patron"/>:<small>{tier==='earned'?L('CONQUISTE','EARN','CONSIGUE'):L('MEMBRO','MEMBER','MIEMBRO')}</small>)}</button>})}</div></fieldset>
      <fieldset disabled={busy} id="club-entrance"><legend>{L('Entrada na sala','Room entrance','Entrada a la sala')}</legend>{tag('PATRONO')}<p>{L('Uma animação curta, sem som. Respeita movimento reduzido e pode ser desligada na sala.','A short, silent animation. Respects reduced motion and can be disabled in the room.','Una animación breve y sin sonido. Respeta movimiento reducido y se puede desactivar en la sala.')}</p><div className="club-options">{CLUB_ENTRANCES.map((entrance,i)=><button type="button" key={entrance} aria-pressed={c.entrance===entrance} aria-disabled={entrance!=='none'&&!patron} onClick={()=>choose(entrance!=='none'&&!patron,()=>{change('entrance',entrance);if(entrance!=='none')playEntry()},'entrance','patron')}>{entranceLabels()[i]}</button>)}</div></fieldset>
      <fieldset disabled={busy} id="club-medal"><legend>{L('Medalha em destaque','Featured medal','Medalla destacada')}</legend>{tag(L('GRÁTIS','FREE','GRATIS'))}<div className="club-options"><button type="button" aria-pressed={!draft.medalId} onClick={()=>setDraft(d=>({...d,medalId:null}))}>{L('Nenhuma','None','Ninguna')}</button>{medals.map(m=><button type="button" key={m.id} aria-pressed={draft.medalId===m.id} onClick={()=>setDraft(d=>({...d,medalId:m.id}))}>{multiplayerMedalIcon(m.medalKey)} {multiplayerMedalAwardLabel(m)}</button>)}</div>{!medals.length&&<p>{L('Suas conquistas aparecerão aqui.','Your achievements will appear here.','Tus logros aparecerán aquí.')}</p>}</fieldset>
      <section className="club-achievements"><h2>{L('Suas conquistas','Your achievements','Tus logros')}</h2><MultiplayerMedalGallery medals={medals.map(m=>({...m,equipped:draft.frame===`medal:${m.id}`}))} isMember={false}/></section>
    </section>}</div>
    {!visitor&&<footer className="club-savebar" data-focus-cover=""><div className={patronOffer?'has-offer':undefined}><strong>{busy?L('Salvando…','Saving…','Guardando…'):dirty?L('Alterações na prévia','Preview changes','Cambios en vista previa'):L('Tudo salvo','All saved','Todo guardado')}</strong><span role="status" id={statusId}>{message||L('A prévia mostra como os outros vão te ver.','The preview shows how others will see you.','La vista previa muestra cómo te verán los demás.')}</span>
      {/* Outside the status region: a button inside it would be read as part of the announcement.
          The label alone does not say what it is about, so the message describes the button. */}
      {patronOffer&&<button type="button" className="club-savebar-offer" aria-describedby={statusId} onClick={()=>seePatron(patronOffer.open,PATRON_CUSTOMIZER_LOCK_SURFACE,patronOffer.section)}>{patronCallLabel()}</button>}
    </div><button type="button" className="btn ghost" disabled={busy||!dirty} onClick={()=>{setDraft(saved);setMessage('')}}>{L('Desfazer','Undo','Deshacer')}</button><button type="button" className="btn green" disabled={busy||!dirty||draft.name.trim().length<2||draft.slug.length<3} onClick={()=>void save()}>{L('Salvar','Save','Guardar')}</button></footer>}
    {entry&&<ClubArrival identity={c} name={draft.name}/>}
  </main>
}
