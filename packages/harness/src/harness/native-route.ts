import type { AdapterName } from '@sanchaymittal/cnk-adapters'
import { supportsNativeChildRoute } from '@sanchaymittal/cnk-adapters'
import type { BurnRouteType } from './burn.js'

export type RoutePreference = 'auto' | 'relay' | 'native'

export interface SelectRouteArgs {
  agent: AdapterName
  parentAgent?: AdapterName
  routePreference?: RoutePreference
}

export interface RouteSelection {
  routeType: BurnRouteType
  nativeCandidate: boolean
  routePreference: RoutePreference
}

export function isNativeRouteCandidate(agent: AdapterName, parentAgent?: AdapterName): boolean {
  return parentAgent !== undefined && parentAgent === agent && supportsNativeChildRoute(agent)
}

export function selectRouteType(args: SelectRouteArgs): RouteSelection {
  const routePreference = args.routePreference ?? 'auto'
  const nativeCandidate = isNativeRouteCandidate(args.agent, args.parentAgent)

  if (routePreference === 'relay') {
    return { routeType: 'relay', nativeCandidate, routePreference }
  }

  if (routePreference === 'native') {
    if (!nativeCandidate) {
      throw new Error(
        `native route requested for ${args.parentAgent ?? 'unknown'} -> ${args.agent}, but no native child route is available`,
      )
    }
    return { routeType: 'native', nativeCandidate, routePreference }
  }

  return {
    routeType: nativeCandidate ? 'native' : 'relay',
    nativeCandidate,
    routePreference,
  }
}
