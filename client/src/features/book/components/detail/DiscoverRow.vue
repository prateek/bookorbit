<script setup lang="ts">
import { ref, computed, nextTick, onMounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { Plus } from '@lucide/vue'

import type { RelatedShelfItem, SeriesBookRecommendation } from '@bookorbit/types'
import { api } from '@/lib/api'
import BookCarousel from '@/features/book/components/detail/BookCarousel.vue'
import SeriesChapterStrip from '@/features/book/components/detail/SeriesChapterStrip.vue'
import ShelfScrollButtons from '@/features/book/components/detail/ShelfScrollButtons.vue'
import EditionsTable from '@/features/book/components/link/EditionsTable.vue'
import type { EditionEntry } from '@/features/book/lib/book-editions'
import { seriesLocation } from '@/features/series/lib/series-location'
import { formatNumber } from '@/i18n/formatters'
import { relatedShelfCard, withoutItemsIn } from '@/features/book/components/detail/related-shelf'

type Section = 'series' | 'author' | 'similar'

const props = withDefaults(
  defineProps<{
    bookId: number
    seriesId?: number | null
    seriesName: string | null
    authorCount: number
    /** The author's name when the book has exactly one, for the "More by" heading. */
    authorName?: string | null
    /** Cover size for the shelf; 'lg' is the book detail layout. */
    size?: 'md' | 'lg'
    /** Drops the top rule and margin when the row sits in its own grid cell. */
    flush?: boolean
    /** Every edition of this book's work, this one included; two or more add an Editions section, first. */
    editions?: EditionEntry[]
    canAddEdition?: boolean
    canMakeMainEdition?: boolean
    removableEditionIds?: number[]
    editionsPending?: boolean
  }>(),
  {
    seriesId: null,
    authorName: null,
    size: 'md',
    flush: false,
    editions: () => [],
    canAddEdition: false,
    canMakeMainEdition: false,
    removableEditionIds: () => [],
    editionsPending: false,
  },
)

const emit = defineEmits<{
  'add-edition': []
  'make-main-edition': [bookId: number]
  'remove-edition': [bookId: number]
  /** The series window around this book, current book included, in reading order. */
  'series-books': [books: SeriesBookRecommendation[]]
}>()

const { t } = useI18n()

const seriesBooks = ref<SeriesBookRecommendation[]>([])
const authorItems = ref<RelatedShelfItem[]>([])
const similarItems = ref<RelatedShelfItem[]>([])
const loading = ref<Record<Section, boolean>>({ series: false, author: false, similar: false })

const seriesCarouselRef = ref<InstanceType<typeof BookCarousel> | null>(null)
const authorCarouselRef = ref<InstanceType<typeof BookCarousel> | null>(null)
const similarCarouselRef = ref<InstanceType<typeof BookCarousel> | null>(null)

const editionsHeadingRef = ref<HTMLElement | null>(null)

let requestToken = 0

const hasEditions = computed(() => props.editions.length > 1)
const editionCount = computed(() => formatNumber(props.editions.length))
const isMagazine = computed(() => seriesBooks.value.some((b) => b.issue))

const hasOtherSeriesBooks = computed(() => seriesBooks.value.some((b) => b.id !== props.bookId))
const filteredSimilar = computed(() => withoutItemsIn(similarItems.value, authorItems.value))

const authorCards = computed(() => authorItems.value.map((item) => relatedShelfCard(item, t)))
const similarCards = computed(() => filteredSimilar.value.map((item) => relatedShelfCard(item, t)))

const showSeries = computed(() => loading.value.series || hasOtherSeriesBooks.value)
const showAuthor = computed(() => loading.value.author || authorItems.value.length > 0)
const showSimilar = computed(() => loading.value.similar || filteredSimilar.value.length > 0)
const hasAnyContent = computed(() => hasEditions.value || showSeries.value || showAuthor.value || showSimilar.value)

const seriesHeading = computed(() => t(isMagazine.value ? 'book.detail.discover.moreIssues' : 'book.detail.discover.inThisSeries'))
const seriesPage = computed(() => (props.seriesId == null ? null : seriesLocation(props.seriesId, isMagazine.value ? 'periodical' : null)))
const authorHeading = computed(() =>
  props.authorName ? t('book.detail.discover.moreByAuthor', { name: props.authorName }) : t('book.detail.discover.moreByAuthors'),
)

const ENDPOINTS: Record<Section, (bookId: number) => string> = {
  series: (bookId) => `/api/v1/books/${bookId}/series-books`,
  author: (bookId) => `/api/v1/books/${bookId}/author-books?group=series`,
  similar: (bookId) => `/api/v1/books/${bookId}/recommendations?group=series`,
}

async function fetchSection(section: Section, token: number) {
  loading.value = { ...loading.value, [section]: true }
  try {
    const res = await api(ENDPOINTS[section](props.bookId))
    if (!res.ok || token !== requestToken) return
    const data = await res.json()
    if (token !== requestToken) return
    if (section === 'series') seriesBooks.value = data
    else if (section === 'author') authorItems.value = data
    else similarItems.value = data
  } catch {
    // Related shelves are optional; a failed lookup leaves its section out.
  } finally {
    if (token === requestToken) loading.value = { ...loading.value, [section]: false }
  }
}

async function loadShelves() {
  const token = ++requestToken
  seriesBooks.value = []
  authorItems.value = []
  similarItems.value = []
  loading.value = { series: false, author: false, similar: false }

  const sections: Section[] = []
  if (props.seriesName || props.seriesId != null) sections.push('series')
  if (props.authorCount > 0) sections.push('author')
  sections.push('similar')
  await Promise.all(sections.map((section) => fetchSection(section, token)))
}

/** Brings the Editions section into view, for the strip's "All editions" button. */
async function showEditions() {
  await nextTick()
  const heading = editionsHeadingRef.value
  if (!heading) return
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  heading.scrollIntoView?.({ behavior: reduce ? 'auto' : 'smooth', block: 'center' })
  heading.focus({ preventScroll: true })
}

defineExpose({ showEditions })

function handleAddEdition() {
  emit('add-edition')
}

function handleMakeMainEdition(bookId: number) {
  emit('make-main-edition', bookId)
}

function handleRemoveEdition(bookId: number) {
  emit('remove-edition', bookId)
}

function handleSeriesScrollBack() {
  seriesCarouselRef.value?.scroll('left')
}

function handleSeriesScrollForward() {
  seriesCarouselRef.value?.scroll('right')
}

function handleAuthorScrollBack() {
  authorCarouselRef.value?.scroll('left')
}

function handleAuthorScrollForward() {
  authorCarouselRef.value?.scroll('right')
}

function handleSimilarScrollBack() {
  similarCarouselRef.value?.scroll('left')
}

function handleSimilarScrollForward() {
  similarCarouselRef.value?.scroll('right')
}

onMounted(loadShelves)

watch(
  () => props.bookId,
  (newId, oldId) => {
    if (newId !== oldId) void loadShelves()
  },
)

watch(seriesBooks, (books) => emit('series-books', books))
</script>

<template>
  <div v-if="hasAnyContent" class="flex flex-col gap-8" :class="flush ? 'min-h-0' : 'mt-8 pt-6 border-t border-border'">
    <section v-if="hasEditions" data-test="discover-editions" aria-labelledby="discover-editions-heading">
      <div class="mb-2 flex min-h-11 items-center justify-between gap-3">
        <h2
          id="discover-editions-heading"
          ref="editionsHeadingRef"
          tabindex="-1"
          class="flex min-w-0 items-center gap-2 text-[15px] font-semibold rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span class="truncate">{{ t('book.detail.discover.editions') }}</span>
          <span class="text-[13px] font-medium text-muted-foreground tabular-nums">{{ editionCount }}</span>
        </h2>
        <button
          v-if="canAddEdition"
          type="button"
          class="touch-target inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-[13px] font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-testid="discover-add-edition"
          @click="handleAddEdition"
        >
          <Plus class="size-3.5" aria-hidden="true" />
          {{ t('book.editions.table.add') }}
        </button>
      </div>
      <EditionsTable
        :editions="editions"
        :can-make-main="canMakeMainEdition"
        :removable-book-ids="removableEditionIds"
        :pending="editionsPending"
        @make-main="handleMakeMainEdition"
        @remove="handleRemoveEdition"
      />
    </section>

    <section v-if="showSeries" data-test="discover-series" aria-labelledby="discover-series-heading">
      <div class="mb-2 flex min-h-11 items-center justify-between gap-3">
        <h2 id="discover-series-heading" class="min-w-0 truncate text-[15px] font-semibold">{{ seriesHeading }}</h2>
        <div class="flex shrink-0 items-center gap-1">
          <RouterLink
            v-if="seriesPage"
            data-test="discover-series-all"
            :to="seriesPage"
            class="inline-flex min-h-11 items-center px-2 text-sm font-medium text-primary hover:underline underline-offset-2"
          >
            {{ t('book.detail.discover.seeAll') }}
          </RouterLink>
          <ShelfScrollButtons class="@max-[46rem]/book-detail:hidden" @back="handleSeriesScrollBack" @forward="handleSeriesScrollForward" />
        </div>
      </div>
      <div v-if="loading.series" class="space-y-1 @min-[46rem]/book-detail:hidden" aria-hidden="true">
        <div v-for="i in 6" :key="i" class="h-11 rounded-md bg-muted animate-shimmer" />
      </div>
      <SeriesChapterStrip v-else class="@min-[46rem]/book-detail:hidden" :books="seriesBooks" :current-book-id="bookId" />
      <BookCarousel
        ref="seriesCarouselRef"
        class="hidden @min-[46rem]/book-detail:block"
        :size="size"
        :books="seriesBooks"
        :loading="loading.series"
        :current-book-id="bookId"
        :show-series-index="true"
        :show-header="false"
        captioned
      />
    </section>

    <section v-if="showAuthor" data-test="discover-author" aria-labelledby="discover-author-heading">
      <div class="mb-2 flex min-h-11 items-center justify-between gap-3">
        <h2 id="discover-author-heading" class="min-w-0 truncate text-[15px] font-semibold">{{ authorHeading }}</h2>
        <ShelfScrollButtons @back="handleAuthorScrollBack" @forward="handleAuthorScrollForward" />
      </div>
      <BookCarousel ref="authorCarouselRef" :size="size" :books="authorCards" :loading="loading.author" :show-header="false" captioned />
    </section>

    <section v-if="showSimilar" data-test="discover-similar" aria-labelledby="discover-similar-heading">
      <div class="mb-2 flex min-h-11 items-center justify-between gap-3">
        <h2 id="discover-similar-heading" class="min-w-0 truncate text-[15px] font-semibold">{{ t('book.detail.discover.similar') }}</h2>
        <ShelfScrollButtons @back="handleSimilarScrollBack" @forward="handleSimilarScrollForward" />
      </div>
      <BookCarousel ref="similarCarouselRef" :size="size" :books="similarCards" :loading="loading.similar" :show-header="false" captioned />
    </section>
  </div>
</template>
