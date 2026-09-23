<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { RouterLink, type RouteLocationRaw } from 'vue-router'
import { ChevronLeft, ChevronRight } from '@lucide/vue'

import { useCoverVersions } from '@/features/book/composables/useCoverVersions'
import { STATUS_COLORS, STATUS_ICONS } from '@/features/book/composables/useBookStatus'
import { decodeHtmlEntities } from '@/features/book/lib/display-text'
import { readStatusLabel } from '@/features/book/lib/read-status-label'
import BookCoverArtwork from '@/features/book/components/BookCoverArtwork.vue'
import BookCoverSurface from '@/features/book/components/BookCoverSurface.vue'
import { useI18n } from 'vue-i18n'
import { issueTitleText } from '@/features/series/lib/issue-label'
import type { BookIssue, CoverAspectRatio, ReadStatus, UserBookStatus } from '@bookorbit/types'

export interface CarouselBook {
  /** The book whose cover the card shows; a series card uses its cover book. */
  id: number
  title: string | null
  coverAspectRatio: CoverAspectRatio
  updatedAt?: string | null
  coverVersion?: string
  seriesIndex?: string | null
  /** Set for an issue of a magazine, which is named by its date. */
  issue?: BookIssue
  hasCover: boolean
  authors: string[]
  readStatus?: UserBookStatus | null
  isAudiobook?: boolean
  isComic?: boolean
  /** Unique card key when `id` alone is not, such as a series card keyed by its series. */
  key?: string
  /** Where a tap goes; the book's detail page when omitted. */
  to?: RouteLocationRaw
  /** Line under the title when the shelf is captioned, such as a chapter count. */
  caption?: string | null
}

const props = withDefaults(
  defineProps<{
    books: CarouselBook[]
    loading: boolean
    currentBookId?: number | null
    showSeriesIndex?: boolean
    showHeader?: boolean
    /** 'lg' is the book detail shelf, where the cover is the whole point. */
    size?: 'md' | 'lg'
    /** Prints the title and caption under each cover, for shelves where covers look alike. */
    captioned?: boolean
  }>(),
  {
    currentBookId: null,
    showSeriesIndex: false,
    showHeader: true,
    size: 'md',
    captioned: false,
  },
)

/** Only the first few cards stagger in; later ones would stay blank long after the shelf is on screen. */
const MAX_STAGGERED_CARDS = 6

/** Both ratios resolve to the same cover height, so a mixed shelf stays level. */
const cardWidthClass = computed(() => {
  const square = props.size === 'lg' ? 'w-46' : 'w-38'
  const portrait = props.size === 'lg' ? 'w-31' : 'w-30'
  return { square, portrait }
})

const { t } = useI18n()
const { coverUrl } = useCoverVersions()
const scrollEl = ref<HTMLElement | null>(null)
const coverResetVersion = ref(0)

function scroll(direction: 'left' | 'right') {
  if (!scrollEl.value) return
  scrollEl.value.scrollBy({ left: direction === 'left' ? -240 : 240, behavior: 'smooth' })
}

function handleScrollLeft() {
  scroll('left')
}

function handleScrollRight() {
  scroll('right')
}

function cardKey(book: CarouselBook): string {
  return book.key ?? String(book.id)
}

function cardLocation(book: CarouselBook): RouteLocationRaw {
  return book.to ?? { name: 'book-detail', params: { bookId: book.id } }
}

function displayTitle(book: CarouselBook): string {
  return decodeHtmlEntities(book.title) ?? t('book.detail.details.untitled')
}

function kicker(book: CarouselBook): string {
  return props.showSeriesIndex ? placeLabel(book) : ''
}

function placeLabel(book: CarouselBook): string {
  if (book.issue) return issueTitleText(t, book.issue, '', { short: true })
  return book.seriesIndex == null ? '' : `#${book.seriesIndex}`
}

function isCurrent(book: CarouselBook): boolean {
  return props.currentBookId != null && book.key == null && book.id === props.currentBookId
}

function isAudiobook(book: CarouselBook): boolean {
  return book.isAudiobook ?? false
}

function isComic(book: CarouselBook): boolean {
  return book.isComic ?? false
}

function readStatus(book: CarouselBook): ReadStatus | null {
  const status = book.readStatus?.status
  return status != null && status !== 'unread' ? status : null
}

function cardAspectRatio(book: CarouselBook): string {
  return book.coverAspectRatio
}

function staggerDelay(index: number): string {
  return `${Math.min(index, MAX_STAGGERED_CARDS) * 40}ms`
}

watch(
  () => props.books,
  () => {
    coverResetVersion.value += 1
  },
  { immediate: true },
)

/** Moves only the shelf: bringing the card itself into view would scroll a page whose shelf is below the fold. */
function centerCurrent() {
  const shelf = scrollEl.value
  const card = props.currentBookId == null ? null : shelf?.querySelector(`[data-book-id="${props.currentBookId}"][aria-current="page"]`)
  if (!shelf || !card) return
  const [shelfBox, cardBox] = [shelf.getBoundingClientRect(), card.getBoundingClientRect()]
  shelf.scrollLeft += cardBox.left + cardBox.width / 2 - (shelfBox.left + shelfBox.width / 2)
}

// The scroller can mount after the books arrive, so the element itself is a source.
watch(() => [props.books, props.loading, props.currentBookId, scrollEl.value], centerCurrent, { immediate: true, flush: 'post' })
defineExpose({ scroll })
</script>

<template>
  <div v-if="loading || books.length > 0">
    <div v-if="showHeader" class="flex items-center justify-between mb-4">
      <slot name="header" />
      <div class="flex items-center gap-1 pointer-coarse:hidden">
        <button
          type="button"
          class="h-8 w-8 flex items-center justify-center rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
          :aria-label="t('book.detail.discover.scrollBack')"
          @click="handleScrollLeft"
        >
          <ChevronLeft :size="16" />
        </button>
        <button
          type="button"
          class="h-8 w-8 flex items-center justify-center rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
          :aria-label="t('book.detail.discover.scrollForward')"
          @click="handleScrollRight"
        >
          <ChevronRight :size="16" />
        </button>
      </div>
    </div>

    <div v-if="loading" class="flex gap-6 overflow-x-auto pb-2">
      <div v-for="i in 10" :key="i" class="shrink-0" :class="cardWidthClass.portrait">
        <div class="w-full rounded-sm bg-muted animate-shimmer" style="aspect-ratio: 2/3" />
      </div>
    </div>

    <!-- Room for the ring around the open book, which the scroller would cut off. -->
    <div
      v-else
      ref="scrollEl"
      data-test="carousel-scroller"
      class="flex gap-6 overflow-x-auto pb-2"
      :class="currentBookId ? '-mx-1 -mt-1 px-1 pt-1' : ''"
    >
      <RouterLink
        v-for="(book, index) in books"
        :key="cardKey(book)"
        :to="cardLocation(book)"
        :data-book-id="book.id"
        :aria-current="isCurrent(book) ? 'page' : undefined"
        class="shrink-0 text-left group animate-fade-up"
        :class="book.coverAspectRatio === '1/1' ? cardWidthClass.square : cardWidthClass.portrait"
        :style="{ animationDelay: staggerDelay(index) }"
      >
        <BookCoverSurface
          class="book-cover-surface--spine-fitted relative w-full rounded-sm overflow-hidden transition-transform duration-150 group-hover:[transform:var(--cover-hover-transform)] motion-reduce:group-hover:[transform:none]"
          :class="isCurrent(book) ? 'outline-2 outline-offset-2 outline-primary' : ''"
          :interactive="true"
          :disable-spine="isAudiobook(book)"
          :is-comic="isComic(book)"
          :display-mode="isAudiobook(book) ? 'fill-crop' : undefined"
          :style="{ aspectRatio: cardAspectRatio(book) }"
        >
          <BookCoverArtwork
            :src="coverUrl(book.id, 'thumbnail', book.coverVersion ?? book.updatedAt)"
            :has-cover="book.hasCover"
            :title="book.title"
            :author-line="book.authors.length > 0 ? book.authors.join(', ') : null"
            :is-audio="isAudiobook(book)"
            :seed="book.title ?? String(book.id)"
            :alt="book.title ?? ''"
            :frame-aspect-ratio="cardAspectRatio(book)"
            :mode="isAudiobook(book) ? 'fill-crop' : undefined"
            :reset-key="`${coverResetVersion}:${book.id}`"
            :spine="!isAudiobook(book)"
            :is-comic="isComic(book)"
          />
          <span
            v-if="readStatus(book)"
            data-test="read-status-badge"
            class="absolute top-1.5 left-1.5 z-10 flex items-center gap-1 rounded-full bg-black/70 py-0.5 pr-2 pl-1 text-[11px] font-medium leading-4 text-white pointer-events-none"
          >
            <component :is="STATUS_ICONS[readStatus(book)!]" :size="12" :class="STATUS_COLORS[readStatus(book)!]" aria-hidden="true" />
            {{ readStatusLabel(readStatus(book)!) }}
          </span>
          <span
            v-if="!captioned && kicker(book)"
            class="absolute bottom-1.5 left-1.5 z-10 max-w-[calc(100%-0.75rem)] truncate bg-black/70 text-white text-[11px] font-semibold leading-none px-1.5 py-1 rounded-full pointer-events-none"
          >
            {{ kicker(book) }}
          </span>
        </BookCoverSurface>
        <span v-if="captioned" class="mt-2 block min-w-0">
          <span
            v-if="kicker(book)"
            data-test="card-kicker"
            class="block truncate text-[13px] font-semibold tabular-nums"
            :class="isCurrent(book) ? 'text-primary' : 'text-foreground'"
            >{{ kicker(book) }}</span
          >
          <span
            data-test="card-title"
            class="line-clamp-2 text-[13px] leading-snug"
            :class="kicker(book) ? 'text-muted-foreground' : 'font-medium text-foreground'"
            >{{ displayTitle(book) }}</span
          >
          <span v-if="book.caption" data-test="card-caption" class="mt-0.5 block truncate text-xs text-muted-foreground tabular-nums">{{
            book.caption
          }}</span>
        </span>
      </RouterLink>
    </div>
  </div>
</template>
