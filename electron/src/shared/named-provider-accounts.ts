import type { Backend, Health, RuntimeCatalog } from './types'

export type ProviderAccountMode = 'native' | 'custom'
export type ProviderAccountModes = Partial<Record<Backend, ProviderAccountMode[]>>
export interface NamedProviderAccount {
  id: string
  name: string
  backend: Backend
  mode: ProviderAccountMode
}
export type AccountAction =
  | { action: 'create'; backend: Backend; mode: ProviderAccountMode; name: string }
  | { action: 'read' | 'delete'; id: string }
export interface AccountResult { account?: NamedProviderAccount; login_command?: string | null }

export function providerAccountId(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{32}$/.test(value)) throw new Error('Invalid provider account ID.')
  return value
}

export function accountPath(path: string, id?: string): string {
  return id === undefined ? path : path + (path.includes('?') ? '&' : '?') + 'provider_account_id=' + providerAccountId(id)
}

export function namedAccounts(health: Health | null | undefined, catalog: RuntimeCatalog | null | undefined) {
  const feature = health?.capabilities?.provider_accounts_v1
  if (feature?.available !== true || feature.version !== 1 || !Array.isArray(catalog?.provider_accounts)) return []
  return catalog.provider_accounts.filter(account => account && /^[a-f0-9]{32}$/.test(account.id)
    && typeof account.name === 'string' && account.name.length > 0 && account.name.length <= 128
    && feature.modes?.[account.backend]?.includes(account.mode))
}

export function parseAccountResult(value: unknown, expectedId?: string): AccountResult {
  const result = value as { account?: NamedProviderAccount; login_command?: unknown } | null
  const account = result?.account
  if (!account || !['codex', 'claude', 'cursor', 'opencode', 'gemini'].includes(account.backend)
    || !['native', 'custom'].includes(account.mode) || providerAccountId(account.id) !== (expectedId ?? account.id)
    || typeof account.name !== 'string' || !account.name || account.name.length > 120
    || /[\x00-\x1f\x7f]/.test(account.name) || result.login_command !== null &&
      (typeof result.login_command !== 'string' || result.login_command.length > 8192 || /[\x00-\x1f\x7f]/.test(result.login_command)))
    throw new Error('Invalid provider account response.')
  const { id, backend, mode, name } = account
  return { account: { id, backend, mode, name }, login_command: result.login_command }
}
