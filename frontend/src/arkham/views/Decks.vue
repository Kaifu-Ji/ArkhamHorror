<script lang="ts" setup>
import { ref, computed } from 'vue'
import * as Arkham from '@/arkham/types/Deck'
import Prompt from '@/components/Prompt.vue'
import { fetchDecks, deleteDeck, newDeck, syncDeck, deckErrorMessage } from '@/arkham/api'
import { portraitImage } from '@/arkham/cardImages'
import { STARTER_DECKS, type StarterDeck } from '@/arkham/data/starterDecks'
import { localizedInvestigatorName } from '@/arkham/investigatorName'
import NewDeck from '@/arkham/components/NewDeck.vue';
import Deck from '@/arkham/components/DeckRow.vue';
import DeckToolbar from '@/arkham/components/DeckToolbar.vue';
import PrimaryButton from '@/components/PrimaryButton.vue';
import { useToast } from '@/toasts'
import { useI18n } from 'vue-i18n'
import type { InvestigatorClass } from '@/arkham/helpers'
import { storeToRefs } from 'pinia'
import { useSettings } from '@/stores/settings'
import { loadLibrary } from '@/arkham/customCardLibrary'

const { t } = useI18n()

// A deck laid over with your own investigator draws its row from your library.
const { customCardsEnabled } = storeToRefs(useSettings())
if (customCardsEnabled.value) loadLibrary()

const allDecks = ref<Arkham.Deck[]>([])
const deleteId = ref<string | null>(null)
const toast = useToast()
const showNewDeck = ref(false)
const importingStarter = ref<string | null>(null)
const searchText = ref('')
const sortBy = ref<Arkham.DeckSort>('name')
const filterClasses = ref<InvestigatorClass[]>([])

async function addDeck(d: Arkham.Deck) {
  allDecks.value.push(d)
  showNewDeck.value = false
}

async function importStarter(starter: StarterDeck) {
  if (importingStarter.value !== null) return

  importingStarter.value = starter.id
  const { decklist, investigatorName } = starter
  try {
    const deck = await newDeck(decklist.id, decklist.name, decklist.url, decklist)
    if (!allDecks.value.some(({ id }) => id === deck.id)) allDecks.value.push(deck)
    toast.success(t('starterDecks.imported', { investigator: localizedInvestigatorName(investigatorName) }), { timeout: 3000 })
  } catch (e) {
    toast.error(deckErrorMessage(e) ?? t('starterDecks.importFailed'), { timeout: 8000 })
  } finally {
    importingStarter.value = null
  }
}

async function deleteDeckEvent() {
  const { value } = deleteId
  if (value) {
    deleteDeck(value).then(() => {
      allDecks.value = allDecks.value.filter((deck) => deck.id !== value)
      deleteId.value = null
    })
  }
}

fetchDecks().then((response) => {
  // Keep decks saved while the initial request was still in flight.
  const currentIds = new Set(allDecks.value.map(({ id }) => id))
  allDecks.value = [...response.filter(({ id }) => !currentIds.has(id)), ...allDecks.value]
})

const decks = computed(() => {
  const result = allDecks.value.filter((deck) => {
    const matchesClass = filterClasses.value.length === 0 ||
      filterClasses.value.some((k) => Arkham.deckClass(deck)[k])
    const matchesSearch = !searchText.value ||
      deck.name.toLowerCase().includes(searchText.value.toLowerCase())
    return matchesClass && matchesSearch
  })

  return Arkham.sortDecks(result, sortBy.value)
})

// A sync can fail for a reason the player can act on -- most often a url that no
// longer resolves -- so say which. Unhandled, the click did nothing at all.
async function sync(deck: Arkham.Deck) {
  try {
    const updated = await syncDeck(deck.id)
    allDecks.value = allDecks.value.map((d) => d.id === updated.id ? updated : d)
    toast.success(t('deckSyncedSuccessfully'), { timeout: 3000 })
  } catch (e) {
    toast.error(deckErrorMessage(e) ?? t('deck.syncFailed'), { timeout: 8000 })
  }
}
</script>

<template>
  <div class="page-container">
    <div id="decks">
      <header class="decks-header">
        <h2>{{ $t('decks') }}</h2>
        <PrimaryButton :label="showNewDeck ? t('cancel') : t('deckList.newDeck')" :danger="showNewDeck" @click="showNewDeck = !showNewDeck" />
      </header>

      <div v-if="showNewDeck" class="new-deck-panel">
        <NewDeck always-save @new-deck="addDeck" />
      </div>

      <section class="starter-decks" aria-labelledby="starter-decks-title">
        <h3 id="starter-decks-title">{{ t('starterDecks.title') }}</h3>
        <p>{{ t('starterDecks.description') }}</p>
        <ul class="starter-options">
          <li v-for="starter in STARTER_DECKS" :key="starter.id">
            <button type="button" class="starter-option" :disabled="importingStarter !== null" @click="importStarter(starter)">
              <img :src="portraitImage(starter.investigatorCode)" alt="" />
              <span class="starter-option-label">
                <strong>{{ localizedInvestigatorName(starter.investigatorName) }}</strong>
                <span>{{ t(importingStarter === starter.id ? 'starterDecks.importing' : 'starterDecks.import') }}</span>
              </span>
            </button>
          </li>
        </ul>
      </section>

      <DeckToolbar
        v-model:search="searchText"
        v-model:filterClasses="filterClasses"
        v-model:sortBy="sortBy"
        class="toolbar"
      />

      <div v-if="decks.length === 0" class="empty-state">
        <p>{{ $t('noDecksMatchFilters') }}</p>
      </div>
      <div v-else class="deck-grid">
        <Deck
          v-for="deck in decks"
          :key="deck.id"
          :deck="deck"
          :markDelete="() => deleteId = deck.id"
          :sync="() => sync(deck)"
        />
      </div>

      <Prompt
        v-if="deleteId"
        :prompt="t('areYouSureDeleteDeck')"
        :yes="deleteDeckEvent"
        :no="() => deleteId = null"
      />
    </div>
  </div>
</template>

<style scoped>
#decks {
  width: 70vw;
  max-width: 98vw;
  min-width: 60vw;
  margin: 0 auto;
  box-sizing: border-box;
  padding: 20px 20px 10px;
  @media (max-width: 768px) {
    width: 100%;
    min-width: unset;
    padding: 20px 12px 10px;
    box-sizing: border-box;
  }
}

.decks-header {
  display: flex;
  align-items: center;
  margin-bottom: 10px;

  h2 {
    flex: 1;
    color: var(--title);
    font-size: 2em;
    text-transform: uppercase;
    font-family: teutonic, sans-serif;
    margin: 0;
  }

  @media (max-width: 768px) {
    flex-wrap: wrap;
    gap: 8px;
  }
}

.new-deck-panel {
  background: #111;
  border: 1px solid #2a2a2a;
  border-radius: 8px;
  padding: 20px;
  margin-bottom: 20px;
}

.starter-decks {
  margin: 20px 0;
  color: var(--title);

  h3 {
    margin: 0 0 4px;
    color: var(--text);
    font-size: 1.15rem;
  }

  p {
    margin: 0 0 12px;
    font-size: 0.9rem;
  }
}

.starter-options {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 210px), 1fr));
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.starter-option {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 48px;
  padding: 4px 10px 4px 4px;
  border: 1px solid #494b40;
  border-radius: 4px;
  background: #111;
  color: var(--text);
  font: inherit;
  text-align: start;
  cursor: pointer;

  &:not(:disabled):hover {
    border-color: var(--button-1);
    background: #22251b;
  }

  &:focus-visible {
    outline: 2px solid var(--title);
    outline-offset: 2px;
  }

  &:disabled {
    cursor: wait;
  }

  img {
    width: 40px;
    height: 40px;
    object-fit: cover;
    border-radius: 2px;
  }
}

.starter-option-label {
  display: grid;
  gap: 2px;
  padding-block: 4px;

  span {
    color: var(--title);
    font-size: 0.8rem;
  }
}

.toolbar {
  margin-bottom: 20px;
}

.empty-state {
  padding: 40px;
  text-align: center;
  color: var(--button);
  font-size: 0.9rem;
}

.deck-grid {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

</style>
