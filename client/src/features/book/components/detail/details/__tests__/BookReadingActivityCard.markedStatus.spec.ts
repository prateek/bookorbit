import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { ReadStatus } from '@bookorbit/types'
import BookReadingActivityCard from '../BookReadingActivityCard.vue'

function lines(status: ReadStatus) {
  const wrapper = mount(BookReadingActivityCard, {
    props: { bookId: 7, stats: null, status },
    global: { stubs: { RouterLink: true } },
  })
  return [wrapper.get('[data-test="reading-headline"]').text(), wrapper.get('[data-test="reading-summary-line"]').text()]
}

describe('BookReadingActivityCard for a book marked by hand, without sessions', () => {
  it.each([
    ['reading', 'Reading'],
    ['rereading', 'Rereading'],
    ['on_hold', 'On Hold'],
    ['abandoned', 'Abandoned'],
  ] as const)('names %s instead of saying not started', (status, label) => {
    expect(lines(status)).toEqual([label, 'Start date not set'])
  })

  it('keeps the hint for a book that is still to be read', () => {
    const hint = 'Fills in once you start reading, here or in the apps.'
    expect(lines('want_to_read')).toEqual(['Want to Read', hint])
    expect(lines('unread')).toEqual(['Not started', hint])
  })
})
