import assert from 'node:assert/strict'
import test, { mock } from 'node:test'

import type { ApiResult } from '@cytoscape-web/api-types'

import { ensureOwnStyle, HostStyleApi, matchSourceStyle } from './hostStyles'

// `ok()` / `fail()` live in the api-types package, which ships declarations
// only, so the fakes build the result objects by hand.
const ok = <T>(data: T): ApiResult<T> => ({ success: true, data })
const okVoid = (): ApiResult => ({ success: true, data: undefined })
const failed = (): never =>
  ({ success: false, error: { code: 'TEST', message: 'refused' } }) as never

const STYLE = { nodeShape: {} } as never

type Call = [method: string, ...args: unknown[]]

/** The methods both kinds of host have. */
function commonMethods(calls: Call[], fails: string[]): HostStyleApi {
  return {
    getVisualStyle: (networkId) => {
      calls.push(['getVisualStyle', networkId])
      return fails.includes('getVisualStyle') ? failed() : ok({ visualStyle: STYLE })
    },
    applyVisualStyle: (networkId, visualStyle, options) => {
      calls.push(['applyVisualStyle', networkId, visualStyle, options])
      return fails.includes('applyVisualStyle') ? failed() : ok({ styleId: 'applied' })
    },
  }
}

/** Cytoscape Web 1.1.x: each network owns its styles. */
function perNetworkHost(fails: string[] = []): { api: HostStyleApi; calls: Call[] } {
  const calls: Call[] = []
  const api: HostStyleApi = {
    ...commonMethods(calls, fails),
    getStyles: (networkId) => {
      calls.push(['getStyles', networkId])
      return fails.includes('getStyles')
        ? failed()
        : ok({
            styles: [
              { name: 'Old', active: false },
              { name: 'Current', active: true },
            ],
          })
    },
  }
  return { api, calls }
}

/** A later host: networks share the styles of the workspace. */
function sharedStyleHost(
  options: { kind?: 'builtin' | 'workspace'; users?: string[]; fails?: string[] } = {},
): { api: HostStyleApi; calls: Call[] } {
  const { kind = 'workspace', users = ['net-1'], fails = [] } = options
  const calls: Call[] = []
  const networksOf: Record<string, string[]> = { other: ['net-7'], s1: [...users] }
  let copies = 0
  let assigned = { styleId: 's1', name: 'Style 1', kind }
  const api: HostStyleApi = {
    ...commonMethods(calls, fails),
    getAssignedStyle: () => (fails.includes('getAssignedStyle') ? failed() : ok(assigned)),
    listStyles: () =>
      fails.includes('listStyles')
        ? failed()
        : ok({ styles: Object.entries(networksOf).map(([id, networkIds]) => ({ id, networkIds })) }),
    duplicateStyle: (styleId) => {
      calls.push(['duplicateStyle', styleId])
      if (fails.includes('duplicateStyle')) return failed()
      const copyId = `copy-${++copies}`
      networksOf[copyId] = []
      return ok({ styleId: copyId })
    },
    assignStyle: (networkId, styleId) => {
      calls.push(['assignStyle', networkId, styleId])
      if (fails.includes('assignStyle')) return failed()
      networksOf[assigned.styleId] = networksOf[assigned.styleId].filter((id) => id !== networkId)
      networksOf[styleId].push(networkId)
      assigned = { styleId, name: 'Copy of Style 1', kind: 'workspace' }
      return okVoid()
    },
  }
  return { api, calls }
}

// Expected failures are logged; keep them out of the test output.
mock.method(console, 'warn', () => {})

test('matchSourceStyle copies the active style, with its name, on a 1.1.x host', () => {
  const { api, calls } = perNetworkHost()
  matchSourceStyle(api, 'source', 'cluster')
  assert.deepEqual(calls, [
    ['getVisualStyle', 'source'],
    ['getStyles', 'source'],
    ['applyVisualStyle', 'cluster', STYLE, { name: 'Current' }],
  ])
})

test('matchSourceStyle still copies the style when its name cannot be read', () => {
  const { api, calls } = perNetworkHost(['getStyles'])
  matchSourceStyle(api, 'source', 'cluster')
  assert.deepEqual(calls.at(-1), ['applyVisualStyle', 'cluster', STYLE, undefined])
})

test('matchSourceStyle applies nothing when the source style cannot be read', () => {
  const { api, calls } = perNetworkHost(['getVisualStyle'])
  matchSourceStyle(api, 'source', 'cluster')
  assert.deepEqual(calls, [['getVisualStyle', 'source']])
})

test('matchSourceStyle does not throw when the host refuses the style', () => {
  const { api } = perNetworkHost(['applyVisualStyle'])
  assert.doesNotThrow(() => matchSourceStyle(api, 'source', 'cluster'))
})

test('matchSourceStyle adds no style where the host already shares it', () => {
  const { api, calls } = sharedStyleHost()
  matchSourceStyle(api, 'source', 'cluster')
  assert.deepEqual(calls, [])
})

test('ensureOwnStyle has nothing to do on a 1.1.x host', () => {
  const { api, calls } = perNetworkHost()
  assert.equal(ensureOwnStyle(api, 'net-1'), true)
  assert.deepEqual(calls, [])
})

test('ensureOwnStyle keeps a style only this network uses', () => {
  const { api, calls } = sharedStyleHost({ users: ['net-1'] })
  assert.equal(ensureOwnStyle(api, 'net-1'), true)
  assert.deepEqual(calls, [])
})

test('ensureOwnStyle gives the network its own copy of a shared style, once', () => {
  const { api, calls } = sharedStyleHost({ users: ['net-1', 'net-2'] })
  assert.equal(ensureOwnStyle(api, 'net-1'), true)
  assert.equal(ensureOwnStyle(api, 'net-1'), true)
  assert.deepEqual(calls, [
    ['duplicateStyle', 's1'],
    ['assignStyle', 'net-1', 'copy-1'],
  ])
})

test('ensureOwnStyle copies a built-in style even when no other network uses it', () => {
  const { api, calls } = sharedStyleHost({ kind: 'builtin', users: ['net-1'] })
  assert.equal(ensureOwnStyle(api, 'net-1'), true)
  assert.deepEqual(calls, [
    ['duplicateStyle', 's1'],
    ['assignStyle', 'net-1', 'copy-1'],
  ])
})

for (const method of ['getAssignedStyle', 'listStyles', 'duplicateStyle', 'assignStyle']) {
  test(`ensureOwnStyle reports failure when ${method} fails`, () => {
    const { api } = sharedStyleHost({ users: ['net-1', 'net-2'], fails: [method] })
    assert.equal(ensureOwnStyle(api, 'net-1'), false)
  })
}
