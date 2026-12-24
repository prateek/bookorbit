# What we carry

Everything `downstream` adds to upstream, grouped by feature. [FORK.md](FORK.md) explains how the fork is maintained.

Update an entry in the commit that changes what we carry, whether that is a PR, a fold or a sync. Folding commits changes nothing here. Leave out commit SHAs and migration numbers, because a sync changes both. A new entry says what the change does, why we keep it, whether it could go upstream, and when to drop it.

Drop any entry once upstream ships the same behavior; "Drop when" adds what to look for. Dropping a feature never removes its migration, which production has run. Nothing here has been offered upstream yet, and nothing is until Prateek asks. "Could go upstream" means that the change has nothing fork-specific in it, not that upstream wants it.

## Reading serials

Prateek's library holds web serials with one EPUB per chapter. Each chapter becomes a book, so a series of hundreds of chapters floods lists and counts.

### Chapter order and the continue target

- **What:** Series listings, next-book lookups, Up Next, OPDS and recommendations break ties in the series index by release date. The series API returns where to continue, marks chapters read in bulk, and pages around a chapter.
- **Why:** Many chapters have no number or share one, and upstream then falls back to import order. The other serial features build on this.
- **Upstream:** Could go upstream, starting with the ordering.
- **Drop when:** Upstream orders ties by date and its series API gives a continue target for long series.

### Home shelves and scan alerts

- **What:** Recently Added shows a series once, Up Next accepts unnumbered chapters, Discover starts at the first entry of a series, and Continue Reading lists only books marked as reading. Scan notifications name what arrived and fold into an unread one.
- **Why:** One serial that adds dozens of chapters otherwise fills the dashboard.
- **Upstream:** Could go upstream, but it contradicts upstream's tests; see [Deliberate differences](#deliberate-differences).
- **Drop when:** Upstream can group these shelves by series.

### Series page

- **What:** A Continue button, a dense chapter list with read state and an unread filter, mark-read up to a chapter, a jump to the next unread one, and a return to the chapter and scroll position the reader left.
- **Why:** Upstream's page opens on metadata and a wall of covers.
- **Upstream:** Could go upstream after the continue target.
- **Drop when:** Upstream's page can resume and list a long series.

### Unfollow a serial

- **What:** A reader can unfollow a series, which takes it out of Up Next, Recently Added and new-chapter push. Smart Scopes can filter on it. Migration `add_user_unfollowed_series`.
- **Why:** A dropped serial otherwise keeps announcing chapters.
- **Upstream:** Could go upstream, but it needs a schema change.
- **Drop when:** Upstream has a per-user way to mute a series. Move the stored choices over first.

### Count a series as one book

- **What:** A library setting, off by default, that counts all finished books of a series as one in goals, statistics and achievements. Migration `count_series_as_one_book`.
- **Why:** A finished serial otherwise adds hundreds of books to a reading goal.
- **Upstream:** Could go upstream, but it needs a schema change.
- **Drop when:** Upstream offers an equivalent setting. Until then each sync has to apply it to new counts; see [Deliberate differences](#deliberate-differences).

### Book, author and collection pages in serial terms

- **What:** Book pages get a back button, previous and next in series, a chapter strip, and related shelves with one card per series. Author, scope and collection pages count series, chapters and unread books, with plural forms in the English and Greek catalogs.
- **Why:** These pages otherwise list one card per chapter, so a chapter's page fills with its own siblings.
- **Upstream:** The navigation and back button could go upstream. The wording and grouping fit serials more than ordinary books.
- **Drop when:** Upstream groups related books by series. This is also the first to narrow if it keeps conflicting, because it is mostly presentation.

## Reader

### Next-chapter handoff

- **What:** A card at the end of a chapter offers the next one, marks this one read, and says when the reader has caught up. A turn past the last page, the footer's next button, or the bottom of a scrolled chapter brings it up. Back goes to the series page at the current chapter.
- **Why:** Each chapter is its own file, so moving on otherwise means leaving the reader to find the next book.
- **Upstream:** Could go upstream. [Issue 1829](https://github.com/bookorbit/bookorbit/issues/1829) asks for part of it.
- **Drop when:** Upstream's reader opens the next book in a series by itself, from paged and scrolled layouts.

### Chapter panel

- **What:** The reader's contents panel lists the series' chapters with their read state and loads more on request.
- **Why:** A one-chapter EPUB has no useful table of contents.
- **Upstream:** Could go upstream after the handoff, whose route helper it uses.
- **Drop when:** Upstream can switch books in a series from inside the reader.

### Peek and reread rules

- **What:** Opening a finished book shows it without tracking. Only Read again or the Start reading badge starts a reread, and returning to a chapter that was just finished reopens the saved place.
- **Why:** Glancing back at an old chapter otherwise marks it as being reread.
- **Upstream:** Could go upstream.
- **Drop when:** Upstream stops starting rereads from a plain open.

### Progress that survives iOS

- **What:** Pending progress and sessions are sent when the page is hidden, scrolled progress reaches 100 percent, the wake lock is released when idle, and EPUB resource URLs carry a version so a replaced file is never served from cache.
- **Why:** iOS suspends a Home Screen app without warning, which lost the last page turn.
- **Upstream:** Could go upstream as separate fixes.
- **Drop when:** Upstream saves on page hide and measures scroll progress to the bottom of the screen.

### Touch controls and phone layout

- **What:** Tap zones turn pages, bars stay until the next tap, controls and sheets are sized for a finger, the page keeps clear of the notch and the screen edge, and the toolbar has a compact phone layout. In-reader settings save as the account default or for this book only.
- **Why:** Upstream's controls are sized for a desktop pointer.
- **Upstream:** Could go upstream in small pieces. Page-turning by click is the subject of [issue 1560](https://github.com/bookorbit/bookorbit/issues/1560).
- **Drop when:** Upstream's web reader has touch zones and phone-sized controls. Expect to drop it piece by piece.

### Reading information

- **What:** The reader chooses what the lines above and below the page show: series and chapter, real page counts in the chapter, chapter number, unread chapters left, percent, or time left at their own pace. Scroll mode shows the same text. Vertical margins are adjustable.
- **Why:** Upstream counts fixed-size locations, so page numbers repeat or skip, and it estimates time from one pace for everyone.
- **Upstream:** Page counts and pace could go upstream first. The settings are optional fields in existing preferences and need no schema change.
- **Drop when:** Upstream counts real pages and lets the reader choose the fields.

### Home Screen status bar color

- **What:** The iOS status bar takes the page color while the reader is open, including in apps installed with upstream's `default` status-bar style.
- **Why:** The bar stays white above a dark page.
- **Upstream:** The theme color could go upstream. The fixed edge for older installs is a workaround and stays here.
- **Drop when:** The check in `client/src/features/reader/shared/status-bar/README.md` shows that iOS no longer needs it.

## Phone and Home Screen app

### Phone app shell

- **What:** A bottom tab bar, safe-area padding, finger-sized targets, bottom sheets that swipe away, taps that end a scroll are ignored, and lists refresh and keep their place when the app returns. A relaunch opens the last screen.
- **Why:** On a phone upstream's web app is the desktop layout behind a drawer.
- **Upstream:** Could go upstream in small pieces.
- **Drop when:** Upstream's web app has its own phone navigation. Take theirs and keep only what it lacks.

### Phone layouts of lists, statistics and settings

- **What:** Book rows and cards get titles, swipe and long-press actions; statistics, achievements and annotations fit a phone and reorder by button; settings open on an index page.
- **Why:** Those screens need a pointer or scroll sideways.
- **Upstream:** Could go upstream one screen at a time.
- **Drop when:** Upstream reworks the screen in question for phones. Check each one at every sync.

### Sign-in, launch and updates

- **What:** Sign-in returns to the requested page and ignores the case of the username. A server that restarts shows a retry screen instead of signing out, and an installed app looks for updates when it returns to the foreground.
- **Why:** A notification tap or launch otherwise ends on the dashboard or the login page.
- **Upstream:** Could go upstream as separate fixes.
- **Drop when:** Upstream keeps the redirect, treats 502 to 504 as unreachable, and rechecks for updates.

### Web push, badges and new arrivals

- **What:** Notifies each reader of new chapters after a quiet window, opens the announced books on tap, and keeps the app badge current. The push tables come from the `mobile-serial-fixes` migration.
- **Why:** A Home Screen app has no other way to learn of a new chapter.
- **Upstream:** Could go upstream, but it needs a schema change and the `web-push` dependency. [Issue 2031](https://github.com/bookorbit/bookorbit/issues/2031) asks for push in the native apps, which is a different channel.
- **Drop when:** Upstream sends web push for new books. Readers would have to subscribe again.

### Offline reading

- **What:** Books download to the device and open without the server. Progress, highlights and bookmarks go to a local copy first and sync later. The reader recognizes a place its own queue delivered, narration included, and offers only what another tab or device saved.
- **Why:** Reading on a plane, and page turns that never wait for the network.
- **Upstream:** [Issue 231](https://github.com/bookorbit/bookorbit/issues/231) asks for it. It is large, so upstream would have to agree on the design first.
- **Drop when:** Upstream's web app reads offline and syncs all three. Deliver every queued change before switching, and check that theirs also tells the reader's own late delivery from another device's progress.

## Server and tools

### External runners

- **What:** A Tools page that starts and watches jobs in a separate service; see `docs/EXTERNAL_RUNNERS.md`. Migration `external_runners`.
- **Why:** Runs jobs from BookOrbit without giving it a shell or the source accounts.
- **Upstream:** The protocol is generic, so it could go upstream, but it needs a schema change and a runner to be useful.
- **Drop when:** Nothing uses it any more, or upstream has a job integration that fits.

### Reading sessions outlive their file

- **What:** Deleting a book file keeps its reading sessions, and a scan that finds a file replaced keeps the last-read time. The key change comes from the `mobile-serial-fixes` migration.
- **Why:** Replacing a chapter with a better edition otherwise erased its reading time and streak days.
- **Upstream:** The last-read fix could go upstream. Upstream now keeps sessions its own way, so the key change stays here.
- **Drop when:** Prateek approves a new migration that goes back to upstream's cascade.

### Migrations that arrive out of order

- **What:** Startup applies migrations that Drizzle would skip, and fails if one is still missing.
- **Why:** Upstream's migrations can be stamped earlier than ours that production already ran.
- **Upstream:** The missing-migration check could go upstream. Applying them out of order matters only to a fork.
- **Drop when:** Upstream's Drizzle applies migrations by name; see [Migrations](FORK.md#migrations).

### A story print test that waited for a dead worker

- **What:** In `story-print.test.ts`, the fake worker dies once it has been given its task instead of 5 ms after the call. Only the test changes.
- **Why:** `readStoryPrint` looks the file up before it listens to the worker. When that took longer than 5 ms, the test missed the death and timed out, which stopped a release.
- **Upstream:** Could go upstream as it stands.
- **Drop when:** Upstream's test no longer kills the worker on a timer.

### A metadata cache test that ran into the sweep before it

- **What:** In `metadata-cache.e2e-spec.ts`, `beforeEach` waits for the cache sweeper to go idle before it empties the table. Only the test changes.
- **Why:** Saving settings starts a sweep that the settings test does not wait for. The sweep then deleted the rows of the next test, "clears one provider and then everything", and the suite needed reruns.
- **Upstream:** Already there. Upstream's e4016c7f6 on `main`, newer than v3.13.0, adds the identical line, so there is nothing to send.
- **Drop when:** The next sync whose release includes e4016c7f6. Take upstream's line and remove this entry.

### Fork maintenance

- **What:** `fork.yml`, `scripts/fork/`, `FORK.md`, this file, `.github/README.md`, and the fork section of `AGENTS.md`.
- **Why:** Checks, releases and syncs for this fork.
- **Upstream:** No.
- **Drop when:** The fork ends.

## Deliberate differences

Upstream's tests and later refactors contradict these on purpose. Keep our behavior through a sync:

- Recently Added folds a series into one entry. Magazine issues follow upstream's rule.
- The Random shelf skips unnumbered chapters of a numbered series.
- The next-book lookup also returns `unreadAfter`.
- A library can count each series as one book (`count_series_as_one_book`). Upstream's newer queries do not know the setting, so at each sync search what upstream added for counts of finished books and apply it there.
- EPUB resources are served `private, no-cache`.
- `reading_sessions.book_file_id` is `ON DELETE SET NULL`, because production has already run that migration; upstream cascades. Deleting a file deletes the sessions that must go with it in code.
