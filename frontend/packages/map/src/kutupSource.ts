import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { appUrl } from '@kutup/session/apps'
import api, { freshAccessToken } from '@kutup/session/client'
import { getAccessToken } from '@kutup/session/store'
import type { MapConfig, MapPreferences } from './config'
import type { MapSource } from './source'

// Kutup's map source: the settings from this server's `/maps`, the relay
// signed with the session's token, the settings page in the account app.

export const mapConfigKey = ['map-config'] as const

function useKutupMapConfig() {
  return useQuery({
    queryKey: mapConfigKey,
    queryFn: async () => (await api.get<MapConfig>('/maps')).data,
    staleTime: 5 * 60_000,
  })
}

/** Saves the person's choices (Kutup's account app and Maps). */
export function useSaveMapPreferences() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (preferences: MapPreferences) =>
      (await api.put<MapConfig>('/maps/preferences', preferences)).data,
    onSuccess: (config) => queryClient.setQueryData(mapConfigKey, config),
  })
}

export const kutupMapSource: MapSource = {
  useMapConfig: useKutupMapConfig,
  relay: { token: getAccessToken, refresh: freshAccessToken },
  // Read when shown: the app directory is known only once the app has booted.
  get settingsUrl() {
    return appUrl('account', '/settings/maps')
  },
}
