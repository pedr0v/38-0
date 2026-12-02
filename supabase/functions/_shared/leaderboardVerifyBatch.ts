export interface VerificationRpcError {
  message?: string
}

export interface VerificationRpcResponse {
  data: unknown
  error: VerificationRpcError | null
}

export interface VerificationRpcClient {
  rpc(
    functionName: string,
    args: Record<string, unknown>,
  ): PromiseLike<VerificationRpcResponse>
}

export async function fetchVerificationCandidates(
  client: VerificationRpcClient,
  dates: readonly string[],
  limit: number,
  engineVersion: number,
): Promise<unknown[]> {
  const { data, error } = await client.rpc('daily_verify_candidates', {
    p_dates: [...dates],
    p_limit: limit,
    p_engine_version: engineVersion,
  })
  if (error) throw new Error(`daily_verify_candidates: ${error.message ?? 'failed'}`)
  return Array.isArray(data) ? data : []
}

export async function applyVerificationVerdicts(
  client: VerificationRpcClient,
  verdicts: readonly Record<string, unknown>[],
): Promise<void> {
  const { error } = await client.rpc('daily_apply_verdicts', { p_verdicts: verdicts })
  if (error) throw new Error(`daily_apply_verdicts: ${error.message ?? 'failed'}`)
}
