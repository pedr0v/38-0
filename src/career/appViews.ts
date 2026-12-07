import { lazyWithChunkRecovery } from '../lazyScreen'

export const CareerHub = lazyWithChunkRecovery(() => import('../screens/CareerHub').then(({ CareerHub }) => ({ default: CareerHub })))
export const CareerDraft = lazyWithChunkRecovery(() => import('../screens/CareerDraft').then(({ CareerDraft }) => ({ default: CareerDraft })))
export const CareerSeasonDesk = lazyWithChunkRecovery(() => import('../components/career/CareerSeasonDesk').then(({ CareerSeasonDesk }) => ({ default: CareerSeasonDesk })))
