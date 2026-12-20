import { ClubCustomizer } from '../components/ClubCustomizer'
import { ClubMedal, ClubStadium } from '../components/ClubIdentity'
import { fetchClubProfile, type ClubProfile } from '../clubProfile'
import { normalizeClubIdentity } from '../clubIdentity'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../authContext'
import { BackButton } from '../components/BackButton'
import { DmThread } from '../components/DmThread'
import { MultiplayerHeadToHead } from '../components/MultiplayerHeadToHead'
import { MultiplayerMedalGallery, MultiplayerPatronFrameGallery } from '../components/MultiplayerMedalGallery'
import { MultiplayerSeriesChip } from '../components/MultiplayerSeriesStatus'
import { PassLevelChip } from '../components/PassLevelChip'
import { ClubProfileIdentity } from '../components/ClubProfileIdentity'
import { MembershipBadge } from '../components/MembershipBadge'
import './MultiplayerProfile.css'
import { loadOwnMultiplayerSeriesTable, multiplayerSeriesLabel, multiplayerSeriesPositionLabel, multiplayerSeriesStanding, type MultiplayerSeriesStanding } from '../multiplayerSeries'
import {
  acceptFriendRequest,
  blockUser,
  cancelFriendRequest,
  declineFriendRequest,
  fetchPublicProfile,
  friendDisplayName,
  isValidUserKey,
  removeFriend,
  sendFriendRequest,
  unblockUser,
  type PublicProfile,
} from '../friends'
import { confirmThen } from '../confirm'
import { blockPlayerQuestion, removeFriendQuestion } from '../friendConfirm'
import { L } from '../i18n'
import { INVALID_RPC_RESPONSE } from '../rpcAnswer'
import type { PatronCustomizerSurface } from '../patronOffer'
import { passportSeasonCompetitionCount } from '../multiplayerPassport'
import {
  MULTIPLAYER_MEMBER_FRAME_KEY,
  equipMyMultiplayerMemberFrame,
  equipMyMultiplayerMedal,
  equipMyMultiplayerPatronFrame,
  fetchMyMultiplayerMedals,
  isMultiplayerPatronFrameKey,
  multiplayerFrameLabel,
  type MultiplayerFrameKey,
  type MultiplayerMedalAward,
} from '../multiplayerMedals'
import {
  MULTIPLAYER_PROFILE_THEME_META,
  fetchMultiplayerPublicProfile,
  fetchMultiplayerPublicProfileByUserKey,
  fetchMyMultiplayerPublicProfile,
  updateMyMultiplayerPublicProfile,
  type MultiplayerProfileTheme,
  type MultiplayerPublicProfile,
} from '../multiplayerProfile'

interface Props {
  slug?: string | null
  userKey?: string | null
  myUserKey?: string | null
  onBack: () => void
  onSignIn: () => void
  onSlugChange: (slug: string) => void
  /** The owner's editor: opens the Patrono section of the plans page from a call for the tier. */
  onPatronOffer?: (surface: PatronCustomizerSurface) => void
}

type FriendMutation = (userKey: string) => ReturnType<typeof sendFriendRequest>

function profileErrorMessage(error: string): string {
  if (error === 'not-found') return L('Jogador não encontrado.', 'Player not found.', 'Jugador no encontrado.')
  if (error === 'blocked') return L('Um bloqueio impede esta ação.', 'A block prevents this action.', 'Un bloqueo impide esta acción.')
  if (error === 'network') return L('Sem conexão. Tente novamente.', 'No connection. Try again.', 'Sin conexión. Inténtalo de nuevo.')
  return L('Não foi possível concluir agora.', 'Could not complete that right now.', 'No se pudo completar ahora.')
}

function suggestedSlug(displayName: string | null): string {
  const normalized = (displayName ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return normalized.length >= 3 ? normalized : 'meu-jogador'
}

export function multiplayerMemberDuration(memberSince: string | null, nowMs = Date.now()): string | null {
  if (!memberSince) return null
  const startedMs = Date.parse(memberSince)
  if (!Number.isFinite(startedMs) || startedMs > nowMs) return null
  const days = Math.max(0, Math.floor((nowMs - startedMs) / 86_400_000))
  if (days < 1) return L('desde hoje', 'since today', 'desde hoy')
  if (days < 30) return L(`há ${days} dia${days === 1 ? '' : 's'}`, `for ${days} day${days === 1 ? '' : 's'}`, `desde hace ${days} día${days === 1 ? '' : 's'}`)
  const months = Math.max(1, Math.floor(days / 30))
  if (months < 12) return L(`há ${months} ${months === 1 ? 'mês' : 'meses'}`, `for ${months} month${months === 1 ? '' : 's'}`, `desde hace ${months} ${months === 1 ? 'mes' : 'meses'}`)
  const years = Math.max(1, Math.floor(days / 365))
  return L(`há ${years} ano${years === 1 ? '' : 's'}`, `for ${years} year${years === 1 ? '' : 's'}`, `desde hace ${years} año${years === 1 ? '' : 's'}`)
}

function publicMedals(profile: MultiplayerPublicProfile): MultiplayerMedalAward[] {
  return profile.medals.map((medal, index) => ({
    id: `public:${medal.seasonKey}:${medal.medalKey}:${index}`,
    medalKey: medal.medalKey,
    seasonKey: medal.seasonKey,
    sourceSeasonNumber: medal.sourceSeasonNumber,
    finalRank: medal.finalRank,
    awardedAt: medal.awardedAt,
    equipped: medal.equipped,
  }))
}

function themeLabel(theme: MultiplayerProfileTheme): string {
  if (theme === 'stadium') return L('Estádio', 'Stadium', 'Estadio')
  if (theme === 'midnight') return L('Noturno', 'Midnight', 'Nocturno')
  if (theme === 'gold') return L('Ouro', 'Gold', 'Oro')
  if (theme === 'neon') return L('Neon', 'Neon', 'Neón')
  if (theme === 'aurora') return L('Aurora', 'Aurora', 'Aurora')
  return L('Clássico', 'Classic', 'Clásico')
}

function memberOnlyThemeMessage(): string {
  return L(
    'Trocar o tema da página é exclusivo para membros.',
    'Changing your page theme is member-only.',
    'Cambiar el tema de la página es exclusivo para miembros.',
  )
}

export function MultiplayerProfile({ slug = null, userKey = null, myUserKey = null, onBack, onSignIn, onSlugChange, onPatronOffer }: Props) {
  const auth = useAuth()
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing' | 'invalid' | 'error'>('loading')
  const [profile, setProfile] = useState<MultiplayerPublicProfile | null>(null)
  const [clubProfile, setClubProfile] = useState<ClubProfile | null>(null)
  const [editing, setEditing] = useState(false)
  const [draftSlug, setDraftSlug] = useState('')
  const [draftBio, setDraftBio] = useState('')
  const [draftTheme, setDraftTheme] = useState<MultiplayerProfileTheme>('classic')
  const [privateMedals, setPrivateMedals] = useState<MultiplayerMedalAward[]>([])
  const [busyId, setBusyId] = useState<string | null>(null)
  // The server gives the série of the caller only, so the page shows it on the player's own page.
  const [ownSeries, setOwnSeries] = useState<MultiplayerSeriesStanding | null>(null)
  const ownerUserId = profile?.isOwner ? auth.userId : null
  useEffect(() => {
    if (!ownerUserId) {
      setOwnSeries(null)
      return
    }
    let active = true
    loadOwnMultiplayerSeriesTable(ownerUserId).then((result) => {
      if (active) setOwnSeries(result.ok ? multiplayerSeriesStanding(result.table) : null)
    }, () => {
      if (active) setOwnSeries(null)
    })
    return () => { active = false }
  }, [ownerUserId])
  const [feedback, setFeedback] = useState<string | null>(null)
  const [connectionProfile, setConnectionProfile] = useState<PublicProfile | null>(null)
  const [connectionStatus, setConnectionStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [actionError, setActionError] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState<string | null>(null)

  // A load that finds the profile under another address (the own profile of /multi/profile, a /u/
  // link, a slug in other letter case) reports the canonical slug and the App moves to it. The
  // address the screen asked for still names that profile for the same account: keep requesting it,
  // so the move does not load the profile again. A second load would put the page back on "Carregando perfil..." and
  // remount the editor, dropping a lock the player tapped in between.
  const [renamed, setRenamed] = useState<{ slug: string, from: { slug: string | null, userKey: string | null }, userId: string | null } | null>(null)
  const sameProfile = renamed !== null && slug === renamed.slug && userKey === null && renamed.userId === auth.userId
  const requestSlug = sameProfile ? renamed.from.slug : slug
  const requestUserKey = sameProfile ? renamed.from.userKey : userKey

  const profileRequest = useRef(0)
  const loadProfile = useCallback(async (requestedSlug: string | null, requestedUserKey: string | null = null) => {
    const request = ++profileRequest.current
    setStatus('loading')
    setFeedback(null)
    setPrivateMedals([])
    setClubProfile(null)
    try {
      const result = requestedSlug
        ? await fetchMultiplayerPublicProfile(requestedSlug)
        : requestedUserKey
          ? await fetchMultiplayerPublicProfileByUserKey(requestedUserKey)
          : await fetchMyMultiplayerPublicProfile()
      if (request !== profileRequest.current) return
      if (!result.ok) {
        setProfile(null)
        setStatus('error')
        return
      }
      if (!result.profile) {
        setProfile(null)
        setStatus('missing')
        return
      }
      setProfile(result.profile)
      setDraftSlug(result.profile.slug ?? suggestedSlug(result.profile.displayName))
      setDraftBio(result.profile.bio ?? '')
      setDraftTheme(result.profile.theme)
      setStatus('ready')
      if (result.profile.slug && result.profile.slug !== requestedSlug) {
        setRenamed({ slug: result.profile.slug, from: { slug: requestedSlug, userKey: requestedUserKey }, userId: auth.userId })
        onSlugChange(result.profile.slug)
      }
      if (result.profile.isOwner) {
        const medals = await fetchMyMultiplayerMedals()
        if (request !== profileRequest.current) return
        // The medal editor must not open over medals that never loaded: saving there would
        // overwrite what the player equipped.
        if (!medals.ok && medals.error === INVALID_RPC_RESPONSE) throw new Error(medals.error)
        if (medals.ok) setPrivateMedals(medals.medals)
      }
      const club = await fetchClubProfile(result.profile.slug, requestedUserKey).catch(() => null)
      if (request === profileRequest.current && club) setClubProfile(club)
    } catch {
      if (request !== profileRequest.current) return
      setProfile(null)
      setStatus('error')
    }
  }, [auth.userId, onSlugChange])

  useEffect(() => {
    const requests = profileRequest
    if (auth.ready === false || auth.paidResolved === false) {
      setStatus('loading')
      return
    }
    if (requestUserKey !== null && !isValidUserKey(requestUserKey)) {
      setProfile(null)
      setStatus('invalid')
      return
    }
    if (!requestSlug && !requestUserKey && !auth.isRegistered) {
      setProfile(null)
      setStatus('ready')
      return
    }
    void loadProfile(requestSlug, requestUserKey)
    return () => { requests.current++ }
  }, [auth.ready, auth.paidResolved, auth.isRegistered, auth.userId, loadProfile, requestSlug, requestUserKey])

  const refreshConnection = useCallback(async (showLoading = true) => {
    const targetUserKey = profile?.userKey
    if (!auth.isRegistered || profile?.isOwner || !targetUserKey) {
      setConnectionProfile(null)
      setConnectionStatus('idle')
      return
    }
    if (showLoading) setConnectionStatus('loading')
    const result = await fetchPublicProfile(targetUserKey)
    if (!result.ok) {
      setConnectionStatus('error')
      setActionError(profileErrorMessage(result.error))
      return
    }
    setConnectionProfile(result.profile)
    setConnectionStatus('ready')
    setActionError(null)
  }, [auth.isRegistered, profile?.isOwner, profile?.userKey])

  useEffect(() => {
    setConnectionProfile(null)
    setActionError(null)
    void refreshConnection()
  }, [refreshConnection])

  const frameKey = (clubProfile?.identity.hideFrame ? null : profile?.equippedFrameKey) as MultiplayerFrameKey | null | undefined
  const equippedPatronFrameKey = isMultiplayerPatronFrameKey(frameKey) ? frameKey ?? null : null
  const medalRows = useMemo(() => profile ? publicMedals(profile) : [], [profile])
  const memberDuration = multiplayerMemberDuration(profile?.memberSince ?? null)

  const beginEditing = () => {
    if (!profile?.isOwner) return
    setDraftSlug(profile.slug ?? suggestedSlug(profile.displayName))
    setDraftBio(profile.bio ?? '')
    setDraftTheme(profile.theme)
    setFeedback(null)
    setEditing(true)
  }

  const saveProfile = async () => {
    if (!profile?.isOwner || busyId) return
    const normalizedSlug = draftSlug.trim().toLowerCase()
    if (normalizedSlug.length < 3 || normalizedSlug.length > 48 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(normalizedSlug)) {
      setFeedback(L('Use de 3 a 48 letras, números ou hífens no endereço.', 'Use 3–48 letters, numbers, or hyphens in the address.', 'Usa de 3 a 48 letras, números o guiones en la dirección.'))
      return
    }
    setBusyId('profile')
    setFeedback(null)
    const result = await updateMyMultiplayerPublicProfile({
      slug: normalizedSlug,
      bio: draftBio.trim() || null,
      theme: draftTheme,
    })
    setBusyId(null)
    if (!result.ok) {
      setFeedback(result.error.includes('theme-members-only')
        ? memberOnlyThemeMessage()
        : result.error === 'profile-slug-taken'
          ? L('Esse endereço já está em uso.', 'That address is already taken.', 'Esa dirección ya está en uso.')
          : L('Não consegui salvar a página agora.', 'Could not save the page right now.', 'No pude guardar la página ahora.'))
      return
    }
    setEditing(false)
    onSlugChange(normalizedSlug)
    await loadProfile(normalizedSlug)
    setFeedback(L('Página atualizada!', 'Page updated!', '¡Página actualizada!'))
  }

  const equipMedal = async (medal: MultiplayerMedalAward) => {
    setBusyId(medal.id)
    const result = await equipMyMultiplayerMedal(medal.id)
    setBusyId(null)
    if (!result.ok) {
      setFeedback(L('Não consegui trocar a moldura agora.', 'Could not change the frame right now.', 'No pude cambiar el marco ahora.'))
      return
    }
    setPrivateMedals((current) => current.map((item) => ({ ...item, equipped: item.id === medal.id })))
    setProfile((current) => current ? {
      ...current,
      // An active Patrono keeps the patron frame and only swaps the displayed medal.
      equippedFrameKey: current.isPatron && isMultiplayerPatronFrameKey(current.equippedFrameKey)
        ? current.equippedFrameKey
        : medal.medalKey,
      equippedMedalKey: medal.medalKey,
      medals: current.medals.map((item) => ({ ...item, equipped: item.medalKey === medal.medalKey && item.seasonKey === medal.seasonKey })),
    } : current)
  }

  const equipPatronFrame = async (frameKey: string) => {
    setBusyId(frameKey)
    const result = await equipMyMultiplayerPatronFrame(frameKey, privateMedals.find((medal) => medal.equipped)?.id ?? null)
    setBusyId(null)
    if (!result.ok) {
      setFeedback(L('Não consegui trocar a moldura agora.', 'Could not change the frame right now.', 'No pude cambiar el marco ahora.'))
      return
    }
    setProfile((current) => current ? { ...current, equippedFrameKey: frameKey } : current)
  }

  const equipMember = async () => {
    setBusyId(MULTIPLAYER_MEMBER_FRAME_KEY)
    const result = await equipMyMultiplayerMemberFrame()
    setBusyId(null)
    if (!result.ok) {
      setFeedback(L('Não consegui trocar a moldura agora.', 'Could not change the frame right now.', 'No pude cambiar el marco ahora.'))
      return
    }
    setPrivateMedals((current) => current.map((item) => ({ ...item, equipped: false })))
    setProfile((current) => current ? {
      ...current,
      equippedFrameKey: MULTIPLAYER_MEMBER_FRAME_KEY,
      equippedMedalKey: null,
      medals: current.medals.map((item) => ({ ...item, equipped: false })),
    } : current)
  }

  const runMutation = async (action: string, mutate: FriendMutation) => {
    const targetUserKey = profile?.userKey
    if (!targetUserKey) return
    setBusyAction(action)
    setActionError(null)
    const result = await mutate(targetUserKey)
    if (!result.ok) {
      setActionError(profileErrorMessage(result.error))
      setBusyAction(null)
      return
    }
    await refreshConnection(false)
    setBusyAction(null)
  }

  const confirmRemove = () => {
    confirmThen(removeFriendQuestion('player_profile'), () => { void runMutation('remove', removeFriend) })
  }

  const confirmBlock = () => {
    confirmThen(blockPlayerQuestion('player_profile'), () => { void runMutation('block', blockUser) })
  }

  const copyLink = async () => {
    if ((!profile?.slug && !profile?.userKey) || typeof location === 'undefined') return
    const path = `/u/${profile.slug ?? profile.userKey}`
    const url = `${location.origin}${path}`
    try {
      await navigator.clipboard.writeText(url)
      setFeedback(L('Link copiado!', 'Link copied!', '¡Enlace copiado!'))
    } catch {
      setFeedback(url)
    }
  }

  if (!slug && !userKey && !auth.isRegistered) {
    return (
      <main className="multiplayer-profile-screen">
        <BackButton onClick={onBack} />
        <section className="paper-panel multiplayer-profile-state">
          <h1 className="display">{L('Sua página multiplayer', 'Your multiplayer page', 'Tu página multijugador')}</h1>
          <p>{L('Entre para criar e personalizar seu perfil público.', 'Sign in to create and customize your public profile.', 'Entra para crear y personalizar tu perfil público.')}</p>
          <button type="button" className="btn green" onClick={onSignIn}>{L('Entrar', 'Sign in', 'Entrar')}</button>
        </section>
      </main>
    )
  }

  if (status === 'loading') return <main className="multiplayer-profile-screen"><BackButton onClick={onBack} /><p className="multiplayer-profile-loading">{L('Carregando perfil...', 'Loading profile...', 'Cargando perfil...')}</p></main>
  if (status === 'error') return <main className="multiplayer-profile-screen"><BackButton onClick={onBack}/><section className="paper-panel multiplayer-profile-state"><h1 className="display">{L('Não foi possível carregar o perfil','Could not load profile','No se pudo cargar el perfil')}</h1><p>{L('Tente novamente em instantes.','Try again in a moment.','Inténtalo de nuevo en unos instantes.')}</p><button type="button" className="btn" onClick={()=>void loadProfile(requestSlug,requestUserKey)}>{L('Tentar novamente','Try again','Reintentar')}</button></section></main>
  if (status === 'missing' || status === 'invalid' || !profile) {
    return (
      <main className="multiplayer-profile-screen">
        <BackButton onClick={onBack} />
        <section className="paper-panel multiplayer-profile-state">
          <p className="kicker">404 · multiplayer</p>
          <h1 className="display">{L('Jogador não encontrado', 'Player not found', 'Jugador no encontrado')}</h1>
          <p>{status === 'invalid'
            ? L('Esta chave de jogador é inválida.', 'This player key is invalid.', 'Esta clave de jugador no es válida.')
            : L('Confira o endereço e tente novamente.', 'Check the address and try again.', 'Revisa la dirección e inténtalo de nuevo.')}</p>
        </section>
      </main>
    )
  }

  if (profile.isOwner && clubProfile) return <ClubCustomizer key={clubProfile.slug ?? auth.userId} profile={clubProfile} medals={privateMedals} onBack={onBack} onPatronOffer={onPatronOffer} onSaved={(next) => { setClubProfile(next); setProfile(next); onSlugChange(next.slug ?? '') }} />

  const identity = normalizeClubIdentity(clubProfile?.identity)
  const season = profile.currentSeason
  // A season of the miles sends the level: it gets a line of its own, and the banner then means
  // the seal (every required competition played). Before the miles the banner is the 36 stamps.
  const passMilesSeason = (season?.passportLevel ?? 0) > 0
  const passportSeal = passMilesSeason ? season?.passportAllCompetitions === true : season?.passportComplete === true
  const actionDisabled = busyAction !== null
  const connectionDisplayName = connectionProfile ? friendDisplayName(connectionProfile) : profile.displayName
  const showConnectionFeatures = !profile.isOwner && (!auth.isRegistered || profile.userKey !== null)
  return (
    <main className="multiplayer-profile-screen club-profile-page">
      <div className="multiplayer-profile-topbar">
        <BackButton onClick={onBack} />
        <div className="multiplayer-profile-actions">
          {(profile.slug || profile.userKey) && <button type="button" className="btn mini ghost" onClick={() => void copyLink()}>{L('COPIAR LINK', 'COPY LINK', 'COPIAR ENLACE')}</button>}
          {profile.isOwner && !editing && <button type="button" className="btn mini green" onClick={beginEditing}>{L('EDITAR PÁGINA', 'EDIT PAGE', 'EDITAR PÁGINA')}</button>}
        </div>
      </div>

      <header className={`club-public-preview club-profile-header is-theme-${profile.theme}`}>
        <ClubProfileIdentity identity={identity} displayName={profile.displayName} slug={profile.slug}
          frameKey={frameKey ?? null} medalKey={profile.equippedMedalKey}
          isMember={profile.isMember} isPatron={profile.isPatron} heading="h1" />
        <div className="club-profile-membership">
          <MembershipBadge tier={profile.isPatron ? 'patron' : profile.isMember ? 'member' : 'none'} />
          {profile.isMember && memberDuration && <span>{memberDuration}</span>}
          {frameKey && <small>{multiplayerFrameLabel(frameKey)}</small>}
        </div>
        <p className="club-profile-bio">{profile.bio || L('Vivendo futebol em todas as eras.', 'Living football across every era.', 'Viviendo el fútbol en todas las eras.')}</p>
      </header>

      <div className="club-profile-layout">
      <div className="club-profile-content">
      {editing && (
        <section className="paper-panel multiplayer-profile-editor" aria-label={L('Editar página', 'Edit page', 'Editar página')}>
          <div className="multiplayer-profile-section-head">
            <div><p className="kicker">{L('customização', 'customization', 'personalización')}</p><h2>{L('Deixe com a sua cara', 'Make it yours', 'Hazla tuya')}</h2></div>
            <button type="button" className="btn mini ghost" onClick={() => setEditing(false)}>{L('CANCELAR', 'CANCEL', 'CANCELAR')}</button>
          </div>
          <label>
            <span>{L('Endereço público', 'Public address', 'Dirección pública')}</span>
            <div className="multiplayer-profile-slug-field"><span>/multi/user/</span><input value={draftSlug} maxLength={48} onChange={(event) => setDraftSlug(event.target.value.replace(/[^a-z0-9-]/gi, '').toLowerCase())} /></div>
          </label>
          <label>
            <span>{L('Bio', 'Bio', 'Bio')}</span>
            <textarea value={draftBio} maxLength={160} rows={3} onChange={(event) => setDraftBio(event.target.value)} />
            <small>{draftBio.length}/160</small>
          </label>
          <fieldset>
            <legend>{L('Tema da página', 'Page theme', 'Tema de la página')}</legend>
            <div className="multiplayer-profile-theme-picker">
              {MULTIPLAYER_PROFILE_THEME_META.map((theme) => {
                const locked = !profile.isMember && theme.key !== profile.theme
                return (
                  <button
                    key={theme.key}
                    type="button"
                    className={`multiplayer-profile-theme is-${theme.key} ${theme.animated ? 'is-animated' : ''} ${locked ? 'is-locked' : ''} ${draftTheme === theme.key ? 'is-selected' : ''}`}
                    aria-pressed={draftTheme === theme.key}
                    aria-disabled={locked}
                    onClick={() => {
                      if (locked) {
                        setFeedback(memberOnlyThemeMessage())
                        return
                      }
                      setDraftTheme(theme.key)
                    }}
                  >
                    <span aria-hidden="true" />
                    {themeLabel(theme.key)}
                    {theme.memberOnly && <small className="multiplayer-profile-theme-crown" aria-hidden="true">👑</small>}
                  </button>
                )
              })}
            </div>
          </fieldset>
          <button type="button" className="btn green multiplayer-profile-save" disabled={busyId !== null} onClick={() => void saveProfile()}>{busyId === 'profile' ? L('SALVANDO...', 'SAVING...', 'GUARDANDO...') : L('SALVAR PÁGINA', 'SAVE PAGE', 'GUARDAR PÁGINA')}</button>
          <div className="multiplayer-profile-frame-editor">
            <p className="kicker">{L('moldura principal', 'primary frame', 'marco principal')}</p>
            {profile.isPatron && (
              <>
                <p className="patron-frames-note">{L('Molduras Patrono', 'Patron frames', 'Marcos Patrono')}</p>
                <MultiplayerPatronFrameGallery
                  isPatron
                  displayName={profile.displayName}
                  equippedFrameKey={equippedPatronFrameKey}
                  compact
                  busyId={busyId}
                  onEquip={(key) => void equipPatronFrame(key)}
                />
              </>
            )}
            <MultiplayerMedalGallery
              medals={privateMedals}
              isMember={profile.isMember}
              compact
              busyId={busyId}
              equippedPatronFrameKey={equippedPatronFrameKey}
              onEquip={(medal) => void equipMedal(medal)}
              onEquipMember={() => void equipMember()}
            />
          </div>
        </section>
      )}

      <section className="multiplayer-profile-stats" aria-label={L('Temporada atual', 'Current season', 'Temporada actual')}>
        <article className="multiplayer-profile-rank-card">
          <p className="kicker">{L('temporada atual', 'current season', 'temporada actual')}</p>
          <strong>{season ? `#${season.rank}` : '—'}</strong>
          <span>{L('posição no ranking', 'ranking position', 'posición en el ranking')}</span>
          {ownSeries && (
            <span className="multiplayer-profile-series">
              <MultiplayerSeriesChip series={ownSeries.series} />
              {multiplayerSeriesLabel(ownSeries.series)} · {multiplayerSeriesPositionLabel(ownSeries)}
            </span>
          )}
        </article>
        <article><strong>{season?.totalPoints ?? 0}</strong><span>{L('pontos', 'points', 'puntos')}</span></article>
        <article><strong>{season?.titles ?? 0}</strong><span>{L('títulos', 'titles', 'títulos')}</span></article>
        <article><strong>{season?.familiesPlayed ?? 0}/{passportSeasonCompetitionCount(season?.seasonKey)}</strong><span>{L('competições', 'competitions', 'competiciones')}</span></article>
        <article><strong>{season?.roomsPlayed ?? 0}</strong><span>{L('salas', 'rooms', 'salas')}</span></article>
      </section>
      {passMilesSeason && <p className="multiplayer-profile-pass"><PassLevelChip level={season?.passportLevel} full /></p>}
      {passportSeal && <p className="multiplayer-profile-passport-complete">★ {L('PASSAPORTE COMPLETO', 'PASSPORT COMPLETE', 'PASAPORTE COMPLETO')} ★</p>}

      <section className="multiplayer-profile-medals">
        <div className="multiplayer-profile-section-head">
          <div><p className="kicker">{L('hall de conquistas', 'achievements hall', 'salón de logros')}</p><h2>{L('Medalhas e molduras', 'Medals and frames', 'Medallas y marcos')}</h2></div>
          <strong>{profile.medals.length}</strong>
        </div>
        <MultiplayerMedalGallery medals={medalRows} isMember={profile.isMember} equippedPatronFrameKey={equippedPatronFrameKey} />
      </section>
      </div>
      <aside className="club-profile-sidebar">
        {identity.featuredMedalKey && <section className="club-profile-highlight"><p className="kicker">{L('Em destaque', 'Featured', 'Destacado')}</p><ClubMedal medalKey={identity.featuredMedalKey}/></section>}
        {identity.stadium && <section className="club-profile-stadium"><p className="kicker">{L('Nossa casa', 'Our home', 'Nuestra casa')}</p><ClubStadium identity={identity}/></section>}
      {showConnectionFeatures && (
        <div className="multiplayer-profile-social">
          <section className="paper-panel profile-actions" aria-labelledby="profile-actions-title">
            <h2 id="profile-actions-title">{L('Conexão', 'Connection', 'Conexión')}</h2>
            {!auth.isRegistered ? (
              <div className="profile-signin-gate">
                <p>{L('Entre para adicionar este jogador, gerenciar amizades e conversar.', 'Sign in to add this player, manage friendships, and chat.', 'Entra para añadir a este jugador, gestionar amistades y conversar.')}</p>
                <button
                  type="button"
                  className="btn green"
                  onClick={() => { auth.wakeAuth(); onSignIn() }}
                >
                  {L('ENTRAR OU CRIAR CONTA →', 'SIGN IN OR CREATE ACCOUNT →', 'ENTRAR O CREAR CUENTA →')}
                </button>
              </div>
            ) : connectionStatus === 'loading' ? (
              <p className="profile-self-note">{L('Carregando conexão...', 'Loading connection...', 'Cargando conexión...')}</p>
            ) : connectionStatus === 'error' ? (
              <button type="button" className="link-btn" onClick={() => { void refreshConnection() }}>
                {L('tentar de novo', 'try again', 'intentar de nuevo')}
              </button>
            ) : connectionProfile?.relation === 'self' ? (
              <p className="profile-self-note">{L('Este é você — seu perfil público visto pelos outros jogadores.', 'This is you — your public profile as other players see it.', 'Este eres tú: tu perfil público como lo ven los demás jugadores.')}</p>
            ) : connectionProfile ? (
              <div className="profile-action-row">
                {connectionProfile.relation === 'none' && (
                  <button type="button" className="btn green" disabled={actionDisabled} onClick={() => { void runMutation('request', (key) => sendFriendRequest(key, 'player_profile')) }}>
                    {L('ADICIONAR AMIGO', 'ADD FRIEND', 'AÑADIR AMIGO')}
                  </button>
                )}
                {connectionProfile.relation === 'outgoing' && (
                  <button type="button" className="btn ghost" disabled={actionDisabled} onClick={() => { void runMutation('cancel', cancelFriendRequest) }}>
                    {L('CANCELAR PEDIDO', 'CANCEL REQUEST', 'CANCELAR SOLICITUD')}
                  </button>
                )}
                {connectionProfile.relation === 'incoming' && (
                  <>
                    <button type="button" className="btn green" disabled={actionDisabled} onClick={() => { void runMutation('accept', (key) => acceptFriendRequest(key, 'player_profile')) }}>
                      {L('ACEITAR PEDIDO', 'ACCEPT REQUEST', 'ACEPTAR SOLICITUD')}
                    </button>
                    <button type="button" className="btn ghost" disabled={actionDisabled} onClick={() => { void runMutation('decline', declineFriendRequest) }}>
                      {L('RECUSAR', 'DECLINE', 'RECHAZAR')}
                    </button>
                  </>
                )}
                {connectionProfile.relation === 'friends' && (
                  <button type="button" className="btn ghost" disabled={actionDisabled} onClick={confirmRemove}>
                    {L('REMOVER AMIGO', 'REMOVE FRIEND', 'ELIMINAR AMIGO')}
                  </button>
                )}
                {connectionProfile.relation === 'blocked' ? (
                  <button type="button" className="btn ghost" disabled={actionDisabled} onClick={() => { void runMutation('unblock', unblockUser) }}>
                    {L('DESBLOQUEAR', 'UNBLOCK', 'DESBLOQUEAR')}
                  </button>
                ) : (
                  <button type="button" className="link-btn profile-block-action" disabled={actionDisabled} onClick={confirmBlock}>
                    {L('Bloquear', 'Block', 'Bloquear')}
                  </button>
                )}
              </div>
            ) : null}
            {actionError && <p className="profile-action-error" role="alert">{actionError}</p>}
          </section>

          {auth.isRegistered && profile.userKey && (
            <MultiplayerHeadToHead
              opponentKey={profile.userKey}
              opponentDisplayName={connectionDisplayName}
              className="profile-head-to-head"
            />
          )}

          {auth.isRegistered && profile.userKey && connectionProfile?.relation === 'friends' && (
            <DmThread
              userKey={profile.userKey}
              displayName={connectionDisplayName}
              myUserKey={myUserKey}
            />
          )}
        </div>
      )}

      </aside>
      </div>
      {feedback && <p className="multiplayer-profile-feedback" role="status">{feedback}</p>}
    </main>
  )
}
