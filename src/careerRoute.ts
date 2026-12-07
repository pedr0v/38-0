export function isCareerPath(path: string): boolean {
  const normalized = path.replace(/\/+$/, '')
  return normalized === '/carreira' || normalized === '/carreira/jogo'
}
