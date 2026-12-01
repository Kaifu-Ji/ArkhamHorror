import { defineStore } from 'pinia'
import { ref } from 'vue'
import { isAxiosError } from 'axios'
import api from '@/api';
import { useSiteSettingsStore } from '@/stores/site_settings'
import { getToken, setToken, clearToken } from '@/authToken';
import {
  Credentials,
  Registration,
  Authentication,
  User,
} from '@/types';

export interface UserState {
  currentUser: User | null
  token: string | null
}

export const useUserStore = defineStore("user", () => {
  const currentUser = ref<User | null>(null)
  const token = ref<string | null>(null)
  const isAdmin = ref(false)
  // set when the server rejected our token rather than the player signing out,
  // so the sign-in form can say why they are looking at it
  const sessionExpired = ref(false)
  /* Set when the server turned the account away rather than the token: an
   * invite-only server refuses a session for an account it has not seen in
   * months, and signing in again will not help, so the sign-in form has to say
   * so instead of leaving them to guess at their password. */
  const accountDormant = ref(false)
  let trialSessionChecked = false

  async function authenticate(credentials: Credentials) {
    const authentication = await api.post<Authentication>('authenticate', credentials)
    token.value = authentication.data.token
    setCurrentUser()
  }

  async function register(registration: Registration) {
    const authentication = await api.post<Authentication>('register', registration)
    token.value = authentication.data.token
    setCurrentUser()
  }

  async function logout() {
    if (useSiteSettingsStore().googlePrivateTrial) await api.post('google/logout')
    dropLocalSession()
  }

  function dropLocalSession() {
    clearToken()
    delete api.defaults.headers.common.Authorization
    signOut()
  }

  async function setCurrentUser() {
    if (useSiteSettingsStore().googlePrivateTrial) {
      await refreshCurrentUser()
      return
    }
    if (token.value) {
      setToken(token.value);
      api.defaults.headers.common.Authorization = `Token ${token.value}`;
      try {
        await refreshCurrentUser()
      } catch (_err) {
        dropLocalSession()
      }
    }
  }

  async function refreshCurrentUser() {
    const { data } = await api.get<User>('whoami')
    currentUser.value = data
    isAdmin.value = data.admin
  }

  async function deleteAccount() {
    await api.delete('account')
    await logout()
  }

  async function loadUserFromStorage() {
    if (currentUser.value) return
    if (useSiteSettingsStore().googlePrivateTrial) {
      if (trialSessionChecked) return
      trialSessionChecked = true
      try {
        await refreshCurrentUser()
      } catch (error) {
        if (!isAxiosError(error) || ![401, 403].includes(error.response?.status ?? 0)) {
          trialSessionChecked = false
          console.error('Could not check the Google trial session', error)
        }
      }
      return
    }
    const tokenFromStorage = getToken();
    if (tokenFromStorage !== null) {
      token.value = tokenFromStorage
      await setCurrentUser()
    }
  }

  function signOut() {
    currentUser.value = null
    token.value = null
    isAdmin.value = false
  }

  return { token, currentUser, isAdmin, sessionExpired, accountDormant, loadUserFromStorage, authenticate, register, logout, dropLocalSession, deleteAccount, setCurrentUser }
})
