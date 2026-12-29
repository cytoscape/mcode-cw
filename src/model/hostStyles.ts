/**
 * The two places where MCODE depends on how the host stores visual styles.
 *
 * - Cytoscape Web 1.1.x: each network owns its styles (`getStyles`).
 * - Later hosts (api-types 1.0.0-beta.6): the workspace holds the styles and
 *   networks share them (`getAssignedStyle`, `listStyles`; `getStyles` is gone).
 *
 * No version of the api-types package declares both, so the methods that differ
 * are declared here as optional and looked up at runtime. Plain functions over
 * the host api object, so they are unit-testable with fakes.
 */
import type { ApiResult, VisualStyleApi } from '@cytoscape-web/api-types'

/** Style methods of a host where each network owns its styles. */
interface PerNetworkStyleMethods {
  getStyles(networkId: string): ApiResult<{ styles: Array<{ name: string; active: boolean }> }>
}

/** Style methods of a host where the networks of a workspace share styles. */
interface SharedStyleMethods {
  getAssignedStyle(
    networkId: string,
  ): ApiResult<{ styleId: string; name: string; kind: 'builtin' | 'workspace' }>
  listStyles(): ApiResult<{ styles: Array<{ id: string; networkIds: string[] }> }>
  duplicateStyle(styleId: string): ApiResult<{ styleId: string }>
  assignStyle(networkId: string, styleId: string): ApiResult
}

/** The slice of the host's style api used here, on either kind of host. */
export type HostStyleApi = Pick<VisualStyleApi, 'getVisualStyle' | 'applyVisualStyle'> &
  Partial<PerNetworkStyleMethods> &
  Partial<SharedStyleMethods>

function hasSharedStyles(api: HostStyleApi): api is HostStyleApi & SharedStyleMethods {
  return typeof api.getAssignedStyle === 'function'
}

/**
 * Make a network just created with `createNetworkFromNodeList` look like its
 * source. Failures are logged, not thrown: the network is usable without it.
 */
export function matchSourceStyle(
  api: HostStyleApi,
  sourceNetworkId: string,
  newNetworkId: string,
): void {
  // The host already gave the new network its source's style. Applying a copy
  // would only add a duplicate style to the workspace.
  if (hasSharedStyles(api)) return

  // The new network starts with a default style; copy the source's active one.
  // This is a snapshot: later edits to either style do not reach the other.
  const sourceStyle = api.getVisualStyle(sourceNetworkId)
  if (!sourceStyle.success) {
    console.warn('Failed to read the source network style:', sourceStyle.error.message)
    return
  }
  const sourceStyles = api.getStyles?.(sourceNetworkId)
  const name = sourceStyles?.success
    ? sourceStyles.data.styles.find((s) => s.active)?.name
    : undefined
  const applied = api.applyVisualStyle(
    newNetworkId,
    sourceStyle.data.visualStyle,
    name ? { name } : undefined,
  )
  if (!applied.success) {
    console.warn('Failed to apply the source style to the cluster network:', applied.error.message)
  }
}

/**
 * Make sure that editing the network's style changes this network only. Where
 * styles are shared, a built-in style, or one other networks use too, is
 * duplicated and the copy assigned to the network; a style only this network
 * uses is kept, so repeated calls do not pile up copies.
 *
 * @returns false when that failed (logged), and the style must not be edited.
 */
export function ensureOwnStyle(api: HostStyleApi, networkId: string): boolean {
  if (!hasSharedStyles(api)) return true

  const assigned = api.getAssignedStyle(networkId)
  if (!assigned.success) {
    console.warn('Failed to read the style of the network:', assigned.error.message)
    return false
  }
  const { styleId, kind } = assigned.data

  if (kind !== 'builtin') {
    const listed = api.listStyles()
    if (!listed.success) {
      console.warn('Failed to list the styles:', listed.error.message)
      return false
    }
    const users = listed.data.styles.find((s) => s.id === styleId)?.networkIds ?? []
    if (users.length === 1 && users[0] === networkId) return true
  }

  const copy = api.duplicateStyle(styleId)
  if (!copy.success) {
    console.warn('Failed to duplicate the style of the network:', copy.error.message)
    return false
  }
  const reassigned = api.assignStyle(networkId, copy.data.styleId)
  if (!reassigned.success) {
    console.warn('Failed to assign the duplicated style:', reassigned.error.message)
    return false
  }
  return true
}
