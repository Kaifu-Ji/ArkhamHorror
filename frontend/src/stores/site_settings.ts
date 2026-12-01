import { defineStore } from 'pinia'
import api from '@/api';
import { setMaintenance } from '@/maintenance';

export interface SiteSettings {
  assetHost: string
  // The server is closed to new accounts (INVITE_ONLY or private trial).
  inviteOnly: boolean
  googlePrivateTrial: boolean | null
  /* The community Discord invite, or null where the deployment has not set one
   * -- development and the offline package, by default. A deployment's own link
   * rather than anything about the game, so it is configuration the server
   * hands over and not a constant in the source. Null leaves the home page's
   * Community panel out entirely. */
  discordInviteUrl: string | null
  /* Where the third edition app is served, or null on a deployment that does
   * not serve it -- development and the offline package, by default. Its own
   * setting rather than a constant here so that whether the two games link to
   * each other is a deployment's choice; null leaves the home page's Third
   * Edition panel out entirely. */
  thirdEditionUrl: string | null
}

const cdnUrl = "https://assets.arkhamhorror.app"
export const baseUrl = import.meta.env.VITE_ASSET_HOST !== undefined ? import.meta.env.VITE_ASSET_HOST : cdnUrl

export const useSiteSettingsStore = defineStore("site_settings", {
  state: () => ({
    assetHost: baseUrl,
    inviteOnly: false,
    googlePrivateTrial: null,
    discordInviteUrl: null,
    thirdEditionUrl: null,
  } as SiteSettings),

  getters: {
    getAssetHost(state) {
      return state.assetHost
    }
  },

  actions: {
    applyHealthLoginMode(response: Response) {
      if (!response.ok || this.googlePrivateTrial !== null) return false
      const mode = response.headers.get('X-Arkham-Login-Mode')
      if (mode !== 'google' && mode !== 'password') return false
      this.googlePrivateTrial = mode === 'google'
      return true
    },

    async init() {
      const { data } = await api.get<SiteSettings & { maintenance: boolean }>('/site-settings', { timeout: 5000 })
      this.assetHost = data.assetHost ?? baseUrl
      this.inviteOnly = data.inviteOnly === true
      this.googlePrivateTrial = data.googlePrivateTrial === true
      this.discordInviteUrl = data.discordInviteUrl ?? null
      this.thirdEditionUrl = data.thirdEditionUrl ?? null
      // This endpoint stays open during maintenance, so a cold load sees it.
      setMaintenance(data.maintenance === true)
    }
  }
})
