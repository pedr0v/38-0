export type MultiplayerRpcRow = Record<string, unknown>

export interface MultiplayerWriteRpcAdapter {
  call(name: string, args: MultiplayerRpcRow): Promise<unknown>
}

function row(value: unknown): MultiplayerRpcRow {
  return value && typeof value === 'object' ? value as MultiplayerRpcRow : {}
}

export function recordMultiplayerDraftProgress(
  adapter: MultiplayerWriteRpcAdapter,
  args: MultiplayerRpcRow,
): Promise<MultiplayerRpcRow> {
  return adapter.call('record_multiplayer_draft_progress', args).then((value) => {
    const result = row(value)
    // Translate expected failures after PostgreSQL commits the request budget.
    if (typeof result.error === 'string') throw new Error(result.error)
    return result
  })
}

export function sendMultiplayerChat(
  adapter: MultiplayerWriteRpcAdapter,
  args: MultiplayerRpcRow,
): Promise<MultiplayerRpcRow> {
  return adapter.call('multiplayer_chat_send', args).then(row)
}

export function beatMultiplayerPresence(
  adapter: MultiplayerWriteRpcAdapter,
  args: MultiplayerRpcRow,
): Promise<MultiplayerRpcRow> {
  return adapter.call('multiplayer_presence_beat', args).then(row)
}

export function listPublicMultiplayerRooms(
  adapter: MultiplayerWriteRpcAdapter,
  now: string,
  includePrivate = false,
): Promise<MultiplayerRpcRow> {
  return adapter.call('list_public_multiplayer_rooms', {
    p_now: now,
    ...(includePrivate ? { p_include_private: true } : {}),
  }).then(row)
}
