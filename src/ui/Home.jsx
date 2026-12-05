import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { createPortal } from 'preact/compat'
import {
  useStore, useNow, getState, startManualEntry, stopRunningEntry, deleteRunningEntry,
  editRunningElapsed, editRunningTitle, editEntry, logCompletedManualEntry, upsertProfile, saveGoalCardLayout, profileById, PODCAST, READING, ANKI, LISTENING, pausedEntry,
  removeRecentManualSession, isHiddenManualSession, setSetting, resumedAt,
} from '../store.js'
import { GENERAL, listeningGoalOf, readingGoalOf, generalGoalOf, ankiGoalOf, customGoalOf, customType, cleanCustomGoals, hasGoal, fillsGoal, counts, computeStreak, dailyTotalsFor, durationOf, goldenStreakDays, goldenTodayMillis, GOLDEN_DAILY_MILLIS, momentumTier, nextMomentumTier, typeLabel, isUnresolved } from '../model/rules.js'
import { dayStart, goalDayStart, formatClock, formatHm, formatDate, addDays, HOUR } from '../model/time.js'
import { languageFill, withAlpha, gradientStops, deepened, isDarkFor, luminance, dimColor } from '../model/theme.js'
import { Ring } from './Ring.jsx'
import { HomeTabs, Dialog, Confirm, DurationInput, hmToMillis, LanguageChip, Bolt, MomentumTierTable, Icon, TypeIcon, TypeLabel, LanguageFilterChip, GoalModeChoice, StreakBadge, MomentumPill, DayPicker, toast, useListEntrance } from './common.jsx'
import { EntryRow, EntryDetails, UncategorizedFolder } from './Entries.jsx'
import { NewCategoryDialog } from './Categories.jsx'
import { startTimer, stopTimer, discardTimer, lastSession, sessionName, recentSessions, fromPhone, pauseTimer, resumeTimer, stopPausedTimer, discardPausedTimer } from './timers.js'
import { ICONS } from './icons.js'

/** Glass's tinted goal cards (glass.css, the phone's glassTint): the language's first, middle and last colours. */
function glassTintVars(stops) {
  return { '--tint-a': stops[0], '--tint-b': stops[Math.floor(stops.length / 2)], '--tint-c': stops[stops.length - 1] }
}


const RUNNING_ORDER = [LISTENING, PODCAST, READING, ANKI]
/** The types something can be running in, in the order the now-tracking bar lists them: the
 *  built-in four, then the user's categories (and a deleted category's, if one still runs). */
function runningOrder(s) {
  const order = [...RUNNING_ORDER, ...(s.settings.customCategories || []).map((c) => customType(c.id))]
  for (const e of s.entries) if (e.endTimeMillis == null && !order.includes(e.contentType)) order.push(e.contentType)
  return order
}

/** The user's categories with a goal in effect for language [p], with that goal in minutes. */
const categoryGoals = (s, p) => (s.settings.customCategories || []).map((c) => [c, customGoalOf(p, c)]).filter(([, g]) => g > 0)

/** Home, laid out like the phone's: title and today's total, what's being tracked (or a dashed
 *  "not tracking" box), Today with Momentum, the goal cards, then Recent. */
export function Home({ nav }) {
  // Today's rows rise into place as they scroll into view (the phone's riseIn).
  const entrance = useListEntrance()
  const [menuOpen, setMenuOpen] = useState(false)
  const s = useStore()
  const now = useNow(1000)
  const [manual, setManual] = useState(null) // {type, profileId}
  const [goalCard, setGoalCard] = useState(null)
  const [golden, setGolden] = useState(false)
  const [details, setDetails] = useState(null)
  const light = !isDarkFor(s.settings.uiColorPreset)

  const running = runningOrder(s).map((t) => s.entries.find((e) => e.endTimeMillis == null && e.contentType === t)).filter(Boolean)
  const todayStart = goalDayStart(now) // goal days run from 4 AM
  // Today's immersion: listening, reading and the categories that count - with a language.
  const todayTotal = s.entries.reduce((t, e) => {
    if (e.startTimeMillis < todayStart || !counts(e.contentType, e.languageProfileId)) return t
    return t + durationOf(e, now)
  }, 0)
  const goldenDays = useMemo(() => goldenStreakDays(s.entries, now), [s.entries, Math.floor(now / 60000)])
  const goldenToday = goldenTodayMillis(s.entries, now)
  const immersing = running.some((e) => counts(e.contentType, e.languageProfileId))

  const sortedCards = s.profiles
    .filter((p) => !p.isAnki && hasGoal(p))
    .sort((a, b) => a.sortOrder - b.sortOrder)
  const drag = useGoalCardDrag(sortedCards, saveGoalCardLayout)
  const cards = drag.order
    ? drag.order.map((id) => sortedCards.find((p) => p.id === id)).filter(Boolean).concat(sortedCards.filter((p) => !drag.order.includes(p.id)))
    : sortedCards
  // A card's width follows its rings (the phone's GoalCardsGrid): side by side = full width,
  // stacked = half. Unpicked cards are half width, except an odd one out: when the half-width cards
  // add up to an odd number, one unpicked card goes full width - the main language (placed first),
  // else the last unpicked one (left where it is). A card picked as stacked is never widened.
  // The redesign starts every card full width, so goals are the top of Home rather than all of it -
  // a choice made on the card still stands.
  // The redesign draws every language as plain full-width lines (GoalLines), so shapes don't apply there;
  // one picked in the normal look is kept for it.
  const choiceOf = (p) => (s.settings.quietUi ? false : drag.stackedOf(p) ?? null)
  const halves = cards.filter((p) => choiceOf(p) !== false)
  const unpicked = halves.filter((p) => choiceOf(p) == null)
  const oddOne = halves.length % 2 === 1 ? unpicked.find((p) => p.isMain) || unpicked[unpicked.length - 1] || null : null
  // The redesign never leaves a hole: a half-width card left without a partner in its run (full width
  // cards split the runs) fills its row instead.
  const loneHalves = new Set()
  if (s.settings.quietUi) {
    let run = []
    const endRun = () => { if (run.length % 2 === 1) loneHalves.add(run[run.length - 1]); run = [] }
    for (const p of cards) { if (choiceOf(p) === false) endRun(); else run.push(p) }
    endRun()
  }
  // Roughly a card's height: the name row plus each ring (about twice as tall), Anki's too.
  const weightOf = (p) => 1 + 2 * ((listeningGoalOf(p) > 0) + (readingGoalOf(p) > 0) + (generalGoalOf(p) > 0) + (ankiGoalOf(p) > 0) + categoryGoals(s, p).length)
  // The shorter column's last card stretches to end level with the other. Where that would stretch it by a
  // whole ring card or more (a one-goal card beside a three-goal one ending up twice its height, mostly
  // empty), the run's cards nobody gave a shape go full width instead, rings side by side. A card picked
  // as half width keeps it - stretched, if that's what it takes.
  const autoWide = new Set()
  let blocks = []
  for (let pass = 0; pass < 4; pass++) {
    const isWide = (p) => choiceOf(p) === false || p === oddOne || loneHalves.has(p) || autoWide.has(p)
    const laidOut = oddOne?.isMain ? [oddOne, ...cards.filter((p) => p !== oddOne)] : cards
    // Full-width cards keep their place and split the half-width ones into separate two-column runs.
    blocks = []
    for (const p of laidOut) {
      if (isWide(p)) { blocks.push({ wide: p }); continue }
      let run = blocks[blocks.length - 1]
      if (!run || run.wide) blocks.push(run = { columns: [[], []], weights: [0, 0] })
      const i = run.weights[0] <= run.weights[1] ? 0 : 1
      run.columns[i].push(p)
      run.weights[i] += weightOf(p)
    }
    if (s.settings.quietUi) break
    let changed = false
    for (const run of blocks) {
      if (run.wide || !run.columns[1].length) continue
      if (Math.abs(run.weights[0] - run.weights[1]) < 3) continue
      for (const p of run.columns.flat()) if (choiceOf(p) == null && !autoWide.has(p)) { autoWide.add(p); changed = true }
    }
    if (!changed) break
  }
  const languages = s.profiles.filter((p) => !p.isAnki)
  const sorted = useMemo(() => [...s.entries].sort((a, b) => b.startTimeMillis - a.startTimeMillis), [s.entries])
  const recent = sorted.filter((e) => !isUnresolved(e)).slice(0, 5)
  // Anki without a language (from before Anki was a mode of each language) is always listed.
  const uncategorized = sorted.filter((e) => isUnresolved(e) && (s.settings.logUncategorized || e.contentType === ANKI))
  const paused = running.length ? null : pausedEntry()
  const activeProfile = running.map((e) => profileById(e.languageProfileId)).find((p) => p && !p.isAnki)
  const gains = useSessionGains(running.length ? running : paused ? [paused] : [], s.entries)
  // Resume's bar grows out of Resume's icon (before the first paint, so it never shows whole first), and a
  // stopped one closes back into it - a copy of the bar as it last was, since the real one is gone by then.
  const barShown = running.length > 0 || !!paused
  const lastBar = useRef(null)
  const wasBar = useRef(barShown)
  useLayoutEffect(() => {
    const slot = gains.slot.current
    if (barShown && !wasBar.current) revealFromResume(slot)
    if (!barShown && wasBar.current) closeIntoResume(slot, lastBar.current)
    wasBar.current = barShown
    lastBar.current = barShown ? slot?.querySelector('.now-banner')?.cloneNode(true) ?? null : null
  })
  // Desktop: Space stops what's running (the newest one), or resumes the last session.
  useEffect(() => {
    const onKey = (e) => {
      if (e.code !== 'Space' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return
      if (e.target.closest?.('input, textarea, select, button, [contenteditable], a') || document.querySelector('.scrim')) return
      e.preventDefault()
      const live = getState().entries.filter((x) => x.endTimeMillis == null)
      if (live.length) stopTimer(live.reduce((a, b) => (b.startTimeMillis > a.startTimeMillis ? b : a)))
      else if (pausedEntry()) resumeTimer(pausedEntry())
      else {
        const last = lastSession()
        if (last) { markResumeReveal(); startTimer(last.contentType, last.languageProfileId, last.mediaTitle) }
        else setManual({})
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const card = (p, wide) => s.settings.quietUi ? <GoalLines key={p.id} profile={p} now={now} running={running} light={light} lifted={drag.id === p.id} selected={drag.selected === p.id} onOpen={() => setGoalCard(p.id)} /> : <GoalCard key={p.id} profile={p} now={now} running={running} light={light} wide={wide}
    lifted={drag.id === p.id} selected={drag.selected === p.id} stacked={drag.stackedOf(p) === true}
    onToggleStacked={drag.selected === p.id ? () => drag.toggleStacked(p, s.settings.quietUi ? drag.stackedOf(p) !== true : wide) : null} onOpen={() => setGoalCard(p.id)} />

  return (
    <>
      {activeProfile && <div class="backdrop-wash" style={{ background: `linear-gradient(${withAlpha(activeProfile.colorHex, light ? 0.18 : 0.28)}, transparent)` }} />}
      {menuOpen && <HomeMenu nav={nav} active={activeProfile} onClose={() => setMenuOpen(false)} />}
      {/* The redesign's header: the same tabs as Entries and Stats, then what today adds up to. */}
      {s.settings.quietUi ? <>
        <HomeTabs current="home" nav={nav}>
          <button class="icon-btn" title="Start a manual session" onClick={() => setManual({})}><Icon name="add" /></button>
        </HomeTabs>
        <div class="quiet-hero">
          {/* Today's total in its own colour; beside it, smaller, the session running now in its language's colour,
              fading in and out as it starts and stops (the phone's SessionPlus, 2026-11-23). */}
          <div class="total-row"><div class="total">{formatHm(todayTotal)}</div><SessionPlus running={running} now={now} profile={activeProfile} light={light} /></div>
          <div class="sub">Immersion Tracker</div>
        </div>
      </> : <div class="home-head">
        <div class="title-col">
          <Title mode={s.settings.titleStyleMode} active={activeProfile} light={light} />
        </div>
        <div class="side">
          <div class="row" style="gap:0">
            <button class="icon-btn" title="Start a manual session" onClick={() => setManual({})}><Icon name="add" /></button>
            {/* Home's menu - Entries and Stats - with the other header button, not before the title. */}
            <button class="icon-btn" title="Menu: entries and stats" onClick={() => setMenuOpen(true)}><Icon name="menu" /></button>
          </div>
          <div class="today-total">Today: {formatHm(todayTotal)}</div>
        </div>
      </div>}

      <div class="now-slot" ref={gains.slot}>
      <SessionGainFloats gains={gains.list} light={light} onDone={gains.remove} />
      {running.length
        ? running.map((e) => <NowTrackingBanner key={e.id} entry={e} now={now} light={light} mode={s.settings.goalCardStyleMode} />)
        : paused
          ? <NowTrackingBanner entry={paused} now={now} light={light} mode={s.settings.goalCardStyleMode} paused onOpen={() => paused.id != null && setDetails(paused.id)} />
          : <IdleBanner now={now} onOther={() => setManual({})} />}
      </div>

      <div class="today-row">
        <h2>Today</h2>
        <MomentumPill days={goldenDays} progress={goldenToday / GOLDEN_DAILY_MILLIS} onClick={() => setGolden(true)} />
        {/* Rearranging the goal cards (a long press on one starts it): the checkmark saves. */}
        {drag.editing && <button class="icon-btn reorder-done" title="Done rearranging" onClick={drag.confirm}><Icon name="check" /></button>}
      </div>

      {!languages.length ? (
        <div class="card center" style="margin-top:8px">
          <h2 style="margin-bottom:4px">Add a language you're studying</h2>
          <p class="muted" style="margin:0 0 14px">Pick a name, a colour and a daily goal - its rings show up here.</p>
          <button class="btn" onClick={() => nav('settings', { addLanguage: true })}>Add language</button>
        </div>
      ) : (
        <div {...drag.handlers}>
          {blocks.map((b, n) => (b.wide
            ? card(b.wide, true)
            : <div class="goal-cols" key={`run${n}`}>{b.columns.map((col, i) => <div key={i}>{col.map((p) => card(p, false))}</div>)}</div>))}
        </div>
      )}

      {/* The redesign, below the goals: the week at a glance, then what was logged today (the phone's WeekStrip
          and Today list); everything older is a tab away under All entries. */}
      {s.settings.quietUi && <>
        <WeekStrip now={now} light={light} />
        <div class="section-header home-section" style="margin:24px 0 4px">Recent</div>
        {(() => {
          const today = recent.filter((e) => e.startTimeMillis >= goalDayStart(now))
          return today.length
            ? <div class="list">{today.map((e) => <EntryRow key={e.id} entry={e} now={now} entrance={entrance} onClick={() => setDetails(e.id)} />)}</div>
            : <p class="muted" style="margin:8px 0">Nothing logged yet today.</p>
        })()}
        {/* Everything older: the All entries tab. */}
        <button class="btn text" style="margin:4px 0 0 -12px" onClick={() => nav('entries', { tab: 'entries' })}>See more</button>
      </>}
      {!s.settings.quietUi && <>
        <div class="divider" />
        <div class="row" style="margin-right:-12px">
          <h2 class="grow">Recent</h2>
          <button class="btn text" onClick={() => nav('entries', { tab: 'entries' })}>See all</button>
        </div>
        {uncategorized.length > 0 && <UncategorizedFolder entries={uncategorized} now={now} onOpen={setDetails} />}
        {!recent.length && !uncategorized.length
          ? <p class="muted" style="margin:12px 0">Nothing tracked yet. Start a session and it'll show up here.</p>
          : <div class="list">{recent.map((e) => <EntryRow key={e.id} entry={e} now={now} entrance={entrance} onClick={() => setDetails(e.id)} />)}</div>}
      </>}

      <StartAgain now={now} running={running} light={light} />

      {manual && <ManualSessionDialog initialType={manual.type} initialProfileId={manual.profileId} onClose={() => setManual(null)} />}
      {goalCard != null && profileById(goalCard) && <GoalEditDialog profile={profileById(goalCard)} onClose={() => setGoalCard(null)}
        onAdd={(type) => { setGoalCard(null); setManual({ type, profileId: goalCard }) }} onSettings={() => { setGoalCard(null); nav('settings', { language: goalCard }) }} />}
      {golden && <GoldenStreakDialog days={goldenDays} todayMillis={goldenToday} immersing={immersing} onClose={() => setGolden(false)} />}
      {details != null && <EntryDetails id={details} onClose={() => setDetails(null)} />}
    </>
  )
}

function Title({ mode, active, light }) {
  if (mode === 'GRADIENT') return <h1 class="app-title gradient">Immersion Tracker</h1>
  if (mode === 'THEME_COLOR') return <h1 class="app-title" style="color:var(--primary);font-weight:900">Immersion Tracker</h1>
  if (mode === 'CURRENT_LANGUAGE' && active) {
    const stops = gradientStops(active)
    return stops && stops.length > 1
      ? <h1 class="app-title gradient" style={{ backgroundImage: `linear-gradient(90deg, ${stops.map((c) => (light ? deepened(c, 0.5) : c)).join(', ')})`, fontWeight: 900 }}>Immersion Tracker</h1>
      : <h1 class="app-title" style={{ color: light ? deepened(active.colorHex, 0.5) : active.colorHex, fontWeight: 900 }}>Immersion Tracker</h1>
  }
  // The current-language title is always this bold, coloured or not: the bolder text is wider, and
  // switching weight as a session gained or lost its language could wrap it to two lines and back.
  if (mode === 'CURRENT_LANGUAGE') return <h1 class="app-title" style="font-weight:900">Immersion Tracker</h1>
  return <h1 class="app-title">Immersion Tracker</h1>
}

/** The phone's NowTrackingBanner: the language's colour taken down to a background, its outline,
 *  "Listening · Japanese · 12:34" in the language colour, the title, and pause / stop / discard. A
 *  session the phone is tracking just says so ("On your phone") - it plays there, so there's
 *  nothing to carry on with in a browser. [paused]: a paused timer - play resumes it, and a tap opens it like any saved entry. */
function NowTrackingBanner({ entry, now, light, mode, paused = false, onOpen }) {
  const profile = profileById(entry.languageProfileId)
  const [edit, setEdit] = useState(false)
  const color = profile?.colorHex || '#6FA8C9'
  const grey = mode === 'GREY_TINT'
  const stops = !grey && gradientStops(profile)
  const bg = grey ? 'var(--surface)' : stops && stops.length > 1
    ? `linear-gradient(90deg, ${stops.map((c) => dimColor(c, 0.9, 0.32, light)).join(', ')})`
    : dimColor(color, 0.9, 0.32, light)
  const ink = light ? deepened(color, 0.42) : color
  const phone = fromPhone(entry)
  const stain = grey ? undefined : stops && stops.length > 1 ? `linear-gradient(90deg, ${stops.map((c) => withAlpha(c, 0.42)).join(', ')})` : withAlpha(color, 0.42)
  const tint = grey ? {} : glassTintVars(stops && stops.length ? stops : [color])
  // A session just started spreads its colour out from the dot (quiet.css), once - but not when the bar is
  // growing out of Resume's icon (revealFromResume): the spread inside that circle read as a ripple.
  const [justStarted] = useState(() => !paused && durationOf(entry, Date.now()) < 3000 && !(resumeReveal && performance.now() - resumeReveal.at < 2500))
  return (
    <div class={`now-banner ${paused ? '' : 'live'} ${justStarted ? 'just-started' : ''} ${grey ? '' : 'tinted'}`} style={{ background: bg, '--goal-stain': stain, ...tint, '--lang': stops?.[0] || color, borderColor: grey ? 'var(--block-line)' : withAlpha(color, 0.6) }} onClick={() => (paused ? onOpen?.() : setEdit(true))}>
      <span class="dot8" style={{ background: profile ? languageFill(profile, 135) : color }} />
      <div class="grow">
        <div class="label-large" style={{ color: ink }}>{!profile && entry.contentType === LISTENING ? typeLabel(entry.contentType) : `${typeLabel(entry.contentType)} in ${profile?.name || 'Uncategorized'}`}, {formatClock(durationOf(entry, now))}</div>
        {entry.mediaTitle && <div class="small ellipsis">{entry.mediaTitle}</div>}
        <div class="small" style={{ color: withAlpha(ink.startsWith('#') ? ink : '#888888', 0.7) }}>
          {paused ? 'Paused, tap to edit' : phone ? 'On your phone' : 'Manual, tap to edit'}
        </div>
      </div>
      {paused
        ? <button class="stop" style={{ color: ink }} title="Resume (Space)" onClick={(ev) => { ev.stopPropagation(); resumeTimer(entry) }}><Icon name="play_arrow" size={24} /></button>
        : !phone && <button class="stop" style={{ color: ink }} title="Pause" onClick={(ev) => { ev.stopPropagation(); pauseTimer(entry) }}><Icon name="pause" size={22} /></button>}
      <button class="stop" style={{ color: ink }} title={paused ? 'Stop and save' : 'Stop and save (Space)'} onClick={(ev) => { ev.stopPropagation(); paused ? stopPausedTimer(entry) : stopTimer(entry) }}><span /></button>
      <button class="stop" style={{ color: ink }} title="Discard without counting its time" onClick={(ev) => { ev.stopPropagation(); paused ? discardPausedTimer(entry) : discardTimer(entry) }}><Icon name="close" size={18} /></button>
      {edit && <EditElapsedDialog entry={entry} onClose={() => setEdit(false)} />}
    </div>
  )
}

/** The phone's SessionGainFloats: a session that ends while Home is on screen floats up off the
 *  now-tracking bar as "+32m" in its language's colour (or gradient), then fades - the game-style
 *  "you earned this". Goes by the bar: a kind leaving it whose entry is still there, closed (a
 *  discard deletes it, so it gets nothing), and at least a minute of time not already floated up. Not on page
 *  load, nor while the tab is in the background. */
/** How much of each entry (by id) a "+32m" has already shown: a resumed session is the same entry
 *  carrying its time so far, so only the time added since the last float counts (the phone's
 *  HomeViewModel.shownGainMillis). Module-level so leaving Home doesn't forget it. */
const shownGainMs = new Map()

function useSessionGains(shown, entries) {
  const [list, setList] = useState([])
  const slot = useRef(null)
  const types = shown.map((e) => e.contentType).join()
  const last = useRef({ types, shown })
  useEffect(() => {
    const prev = last.current
    last.current = { types, shown }
    if (prev.types === types || document.visibilityState !== 'visible') return
    const still = new Set(shown.map((e) => e.contentType))
    const added = []
    let hit = false
    for (const e of prev.shown) {
      if (still.has(e.contentType) || e.id == null) continue
      const saved = entries.find((x) => x.id === e.id)
      if (!saved || saved.endTimeMillis == null) continue
      hit = true
      const total = durationOf(saved)
      const ms = total - (shownGainMs.get(saved.id) || 0)
      if (ms >= 60000) {
        shownGainMs.set(saved.id, total)
        added.push({ key: `${saved.id}-${Date.now()}`, ms, profile: profileById(saved.languageProfileId) })
      }
    }
    if (added.length) setList((l) => [...l, ...added])
    // A session starting lands the same way as one ending.
    const was = new Set(prev.shown.map((e) => e.contentType))
    // An ending to nothing has the bar closing into Resume instead (closeIntoResume) - one movement, not two.
    if (hit && shown.length) hitStop(slot.current)
    else if (hit) { /* closing into Resume */ }
    else if (shown.some((e) => !was.has(e.contentType))) hitStop(slot.current, true)
  })
  return { list, slot, remove: (g) => setList((l) => l.filter((x) => x !== g)) }
}

/** The phone's sessionHitStop: a session ending lands like a blow - the slot snaps to a slight
 *  squash, holds it ~90ms (the "freeze"), then springs back past full size and settles. A session
 *  starting ([start], e.g. Resume clicked) eases into the squash instead of snapping to it, so the
 *  switch to playing is one continuous movement (like the phone's slot, 2026-11-16). */
function hitStop(el, start = false) {
  if (!el?.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  const squash = 'scale(1.025, 0.93)'
  el.animate([
    ...(start ? [{ transform: 'none', offset: 0 }, { transform: squash, offset: 0.14 }] : [{ transform: squash, offset: 0 }]),
    { transform: squash, offset: 0.18 },
    { transform: 'scale(0.992, 1.035)', offset: 0.45 },
    { transform: 'scale(1.004, 0.99)', offset: 0.7 },
    { transform: 'none', offset: 1 },
  ], { duration: 500, easing: 'ease-out' })
}

/** The phone's goalBurst on a New-look goal line: when the goal fills while you watch, sparks in
 *  the language's colours fly off the bar's end behind a spreading flash ring. Rings have their own
 *  burst (Ring.jsx). Not when it's already met as the page opens or comes back to the front. */
function LineBurst({ met, colors }) {
  const [n, setN] = useState(0)
  const last = useRef(met)
  const since = useRef(performance.now())
  useEffect(() => {
    const onVis = () => { if (document.visibilityState === 'visible') since.current = performance.now() }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [])
  useEffect(() => {
    const was = last.current
    last.current = met
    if (met && !was && document.visibilityState === 'visible' && performance.now() - since.current > 1500) setN((x) => x + 1)
  }, [met])
  if (!n) return null
  return (
    <span key={n} class="gl-burst" style={{ '--c0': colors[0] }} aria-hidden="true">
      {Array.from({ length: 18 }, (_, i) => {
        const angle = (360 * i) / 18 + ((i * 37) % 19) - 9
        const reach = 18 + ((i * 53) % 17)
        const c = colors[i % colors.length]
        return <i key={i} style={{ '--a': `${angle}deg`, '--d': `${reach}px`, background: i % 3 === 0 ? `color-mix(in srgb, ${c} 35%, white)` : c }} />
      })}
    </span>
  )
}

function SessionGainFloats({ gains, light, onDone }) {
  return (
    <div class="gain-anchor" aria-hidden="true">
      {gains.map((g) => {
        const color = g.profile?.colorHex || '#6FA8C9'
        const stops = gradientStops(g.profile)
        const ink = (c) => (light ? deepened(c, 0.42) : c)
        const style = stops && stops.length > 1
          ? { backgroundImage: `linear-gradient(90deg, ${stops.map(ink).join(', ')})`, WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent' }
          : { color: ink(color) }
        return <span key={g.key} class="gain-float" style={style} onAnimationEnd={() => onDone(g)}>+{formatHm(g.ms, true)}</span>
      })}
    </div>
  )
}

/** Resume clicked: where its icon circle is and how Resume looked, so the bar it starts can grow out of
 *  that circle over a copy of it (revealFromResume) - the phone's BouncingSlot reveal. */
let resumeReveal = null
function markResumeReveal() {
  const icon = document.querySelector('.now-slot .resume-play')
  const banner = icon?.closest('.idle-banner')
  if (!banner) return
  const r = icon.getBoundingClientRect()
  resumeReveal = { x: r.left + r.width / 2, y: r.top + r.height / 2, r: r.width / 2, clone: banner.cloneNode(true), at: performance.now() }
}

/** The bar Resume started is revealed through a circle growing from Resume's icon until it covers the bar,
 *  the copy of Resume staying underneath until then. Only right after a Resume click. */
function revealFromResume(slot) {
  const from = resumeReveal
  resumeReveal = null
  if (!from || performance.now() - from.at > 2500 || !slot?.animate) return
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  const bar = slot.querySelector('.now-banner')
  if (!bar) return
  const b = bar.getBoundingClientRect()
  const x = from.x - b.left
  const y = from.y - b.top
  const far = Math.hypot(Math.max(x, b.width - x), Math.max(y, b.height - y))
  const under = from.clone
  const slotTop = slot.getBoundingClientRect().top
  Object.assign(under.style, { position: 'absolute', left: '0', right: '0', top: `${b.top - slotTop}px`, margin: '0', pointerEvents: 'none', zIndex: '0' })
  slot.style.position = 'relative'
  slot.prepend(under)
  bar.style.position = 'relative'
  bar.style.zIndex = '1'
  const done = () => { under.remove(); bar.style.zIndex = '' }
  bar.animate(
    [{ clipPath: `circle(${from.r}px at ${x}px ${y}px)` }, { clipPath: `circle(${far}px at ${x}px ${y}px)` }],
    { duration: 420, easing: 'cubic-bezier(.2, 0, 0, 1)' },
  ).finished.then(done, done)
}

/** The phone's bar closing into Resume (BouncingSlot): a copy of the stopped bar over the idle banner, shrinking
 *  inside a circle into Resume's icon (or the middle, with no Resume) until it's gone. */
function closeIntoResume(slot, bar) {
  if (!bar || !slot?.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  const idle = slot.querySelector('.idle-banner')
  if (!idle) return
  const box = idle.getBoundingClientRect()
  const slotTop = slot.getBoundingClientRect().top
  const icon = idle.querySelector('.resume-play')?.getBoundingClientRect()
  const x = icon ? icon.left + icon.width / 2 - box.left : box.width / 2
  Object.assign(bar.style, { position: 'absolute', left: '0', right: '0', top: `${box.top - slotTop}px`, margin: '0', pointerEvents: 'none', zIndex: '1' })
  slot.style.position = 'relative'
  slot.append(bar)
  const h = bar.getBoundingClientRect().height
  const y = h / 2
  const far = Math.hypot(Math.max(x, box.width - x), Math.max(y, h - y))
  const done = () => bar.remove()
  bar.animate(
    [{ clipPath: `circle(${far}px at ${x}px ${y}px)` }, { clipPath: `circle(0px at ${x}px ${y}px)` }],
    { duration: 250, easing: 'cubic-bezier(.3, 0, 1, 1)' }, // quicker than the reveal: a stop answers at once (the phone's RESUME_CLOSE_MILLIS)
  ).finished.then(done, done)
}

/** Not tracking: your last session, one tap from running again (until the Resume button
 *  setting's time since it ended passes), and the way to start anything else. (With nothing to resume, the whole banner opens Add a session.) */
function IdleBanner({ now, onOther }) {
  useStore()
  const last = lastSession(now)
  if (!last) return <div class="idle-banner" role="button" onClick={onOther}>Not tracking. Tap to start a session</div>
  const profile = profileById(last.languageProfileId)
  const color = profile?.colorHex || '#6FA8C9'
  return (
    <div class="idle-banner resume">
      <button class="resume-btn" title="Resume (Space)" onClick={() => markResumeReveal() || startTimer(last.contentType, last.languageProfileId, last.mediaTitle)}>
        <span class="resume-play" style={{ background: withAlpha(color, 0.22), color }}><TypeIcon type={last.contentType} size={24} /></span>
        <span class="grow" style="min-width:0;text-align:left">
          <span class="resume-label">Resume {sessionName(last.contentType, last.languageProfileId)}</span>
          {last.mediaTitle && <span class="resume-title ellipsis">{last.mediaTitle}</span>}
        </span>
      </button>
      <button class="btn text" onClick={onOther}><Icon name="add" size={18} />Other</button>
    </div>
  )
}

/** "Start again", in the empty column to the right of Home on wide screens: the last four
 *  different listening and reading sessions, each one click from running again with the same
 *  title and language - the web can't log anything by itself, so repeating a session should cost
 *  nothing. The one running now is marked, and a click on it stops it. */
function StartAgain({ now, running, light }) {
  const s = useStore()
  const [removing, setRemoving] = useState(null)
  const showRecent = s.settings.showRecentManualSessions !== false
  const groups = useMemo(() => [PODCAST, READING, ...(s.settings.customCategories || []).map((c) => customType(c.id))]
    .map((type) => ({ type, label: typeLabel(type), items: recentSessions(type) }))
    .filter((g) => g.items.length), [s.entries, s.settings.hiddenManualSessions, s.settings.customCategories])
  if (!groups.length) return null
  const ago = (ms) => {
    const d = Math.floor((dayStart(now) - dayStart(ms)) / 86400000)
    return d <= 0 ? 'Today' : d === 1 ? 'Yesterday' : d < 7 ? `${d} days ago` : formatDate(ms)
  }
  return (
    <aside class="start-again" aria-label="Start again">
      <div class="sa-head">
        <Icon name="restore" size={20} />
        <span class="grow">Start again</span>
        <ToggleRecent show={showRecent} count={groups.reduce((n, g) => n + g.items.length, 0)} />
      </div>
      {showRecent && groups.map((g) => (
        <section key={g.type} class="sa-group">
          <div class="sa-group-title"><TypeIcon type={g.type} size={18} />{g.label}</div>
          {g.items.map((e) => {
            const profile = profileById(e.languageProfileId)
            const color = profile?.colorHex || UNRESOLVED_GRAY
            const ink = light ? deepened(color, 0.42) : color
            const live = running.find((r) => r.contentType === g.type && r.languageProfileId === e.languageProfileId && r.mediaTitle === e.mediaTitle)
            return (
              <StartAgainItem key={e.id} class={`sa-item ${live ? 'live' : ''}`} onLongPress={() => setRemoving(e)}
                style={{ '--sa-color': color, '--sa-fill': profile ? languageFill(profile, 180) : color }}
                title={live ? 'Running now - click to stop' : `Start "${e.mediaTitle}" again`}
                onClick={() => (live ? stopTimer(live) : startTimer(g.type, e.languageProfileId, e.mediaTitle))}>
                <span class="sa-bar" />
                <span class="grow" style="min-width:0">
                  <span class="sa-title">{e.mediaTitle}</span>
                  <span class="sa-meta"><b style={{ color: ink }}>{profile?.name || (g.type === LISTENING ? 'Music' : 'Uncategorized')}</b>, {live ? `running ${formatClock(durationOf(live, now))}` : ago(e.startTimeMillis)}</span>
                </span>
                <span class="sa-go"><Icon name={live ? 'stop' : 'play_arrow'} size={20} /></span>
              </StartAgainItem>
            )
          })}
        </section>
      ))}
      {showRecent && <p class="sa-tip"><Icon name="info" size={16} />Click any session to start a new timer with the same title and language, or right-click it to remove it. Press Space to resume the last one.</p>}
      {removing && <RemoveRecentDialog title={removing.mediaTitle} type={removing.contentType} profileId={removing.languageProfileId} onClose={() => setRemoving(null)} />}
    </aside>
  )
}

/** Hide / Show for the recent sessions - remembered, and shared by Add a session and Start again
 *  (the phone's TrackingRepository.showRecentManualSessions). */
function ToggleRecent({ show, count }) {
  return (
    <button class="btn text" style="padding:0 8px;min-height:32px" onClick={() => setSetting('showRecentManualSessions', !show)}>
      <Icon name={show ? 'visibility_off' : 'visibility'} size={18} />{show ? 'Hide' : `Show (${count})`}
    </button>
  )
}

/** One Start again button, which can also be held down (or right-clicked) to remove it. */
function StartAgainItem({ onLongPress, children, ...props }) {
  return <button {...props} {...useLongPress(onLongPress)}>{children}</button>
}

/** The running timer in the browser tab's title, so it can be seen from any other tab. */
export function TabTitle() {
  const s = useStore()
  const now = useNow(1000)
  const live = runningOrder(s).map((t) => s.entries.find((e) => e.endTimeMillis == null && e.contentType === t)).filter(Boolean)
  const label = live.length ? `${formatClock(durationOf(live[0], now))}, ${sessionName(live[0].contentType, live[0].languageProfileId)}` : 'Immersion Tracker'
  useEffect(() => { document.title = label }, [label])
  return null
}

function EditElapsedDialog({ entry, onClose }) {
  const s = useStore()
  const ms = durationOf(entry)
  const [title, setTitle] = useState(entry.mediaTitle || '')
  // Its language too (as the phone's details sheet for a running timer) - changed, it keeps running.
  const [lang, setLang] = useState(entry.languageProfileId ?? null)
  const languages = s.profiles.filter((p) => !p.isAnki)
  const titleInput = useRef(null)
  // Title selected on open, so a quick start's "Manual Japanese session" is replaced by just typing.
  useEffect(() => { titleInput.current?.focus(); titleInput.current?.select() }, [])
  const [h, setH] = useState(String(Math.floor(ms / HOUR)))
  const [m, setM] = useState(String(Math.floor((ms % HOUR) / 60000)))
  const save = () => {
    const t = title.trim()
    if (t && t !== entry.mediaTitle) editRunningTitle(entry.contentType, t)
    if (lang !== (entry.languageProfileId ?? null)) editEntry(entry.id, { languageProfileId: lang })
    const next = hmToMillis(h, m)
    // Only when the time was actually changed - otherwise saving a new title would knock off the
    // seconds that have ticked by since the dialog opened.
    if (next !== Math.floor(ms / 60000) * 60000) editRunningElapsed(entry.contentType, next)
    onClose()
  }
  return (
    <Dialog title="Edit session" onClose={onClose} sheet={false} actions={<>
      <button class="btn text" onClick={onClose}>Cancel</button>
      <button class="btn" onClick={save}>Save</button>
    </>}>
      <label class="field" style="margin-bottom:14px">Title
        <input ref={titleInput} class="input" value={title} onInput={(e) => setTitle(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && save()} />
      </label>
      <div class="muted small" style="margin-bottom:6px">Language</div>
      <div class="chips" style="margin-bottom:14px">
        {languages.map((p) => <LanguageFilterChip key={p.id} profile={p} selected={lang === p.id} onClick={() => setLang(p.id)} />)}
        {(s.settings.logUncategorized || lang == null) && <LanguageFilterChip profile={UNCATEGORIZED_CHIP} selected={lang == null} onClick={() => setLang(null)} />}
      </div>
      <div class="muted small" style="margin-bottom:6px">Time so far</div>
      <DurationInput hours={h} minutes={m} onHours={setH} onMinutes={setM} />
      {/* Started late? Add the minutes you forgot in one tap. */}
      <div class="muted small" style="margin:14px 0 6px">Forgot to start it? Add time</div>
      <div class="chips">
        {[5, 10, 15, 30, 60].map((min) => (
          <button key={min} class="chip" onClick={() => {
            const total = hmToMillis(h, m) + min * 60000
            setH(String(Math.floor(total / HOUR)))
            setM(String(Math.floor((total % HOUR) / 60000)))
          }}>+{formatHm(min * 60000, true)}</button>
        ))}
      </div>
    </Dialog>
  )
}

const LONG_PRESS_MS = 500
const PRESS_SLOP = 8

/** Rearranging the goal cards, like the phone's GoalCardsGrid / GoalCardsReorderState. Outside it
 *  the cards are left alone (a drag scrolls as usual); only a long press on a card starts it.
 *  While it's on, the selected card is highlighted, a card is picked up (and selected) as soon as
 *  it's touched and dragged over another to take that one's place, taps don't open cards, and the
 *  selected card can switch between half width (rings stacked) and full width (rings beside the
 *  name). Nothing is saved
 *  until confirm() (the checkmark) hands [onSave] the new order (ids, first to last - null if
 *  unchanged) and the switched rings ({ id: stacked }); Escape drops it all. The lifted card
 *  follows the finger by a transform worked out from wherever it's laid out now, since it can
 *  change column or go full-width as others move. */
function useGoalCardDrag(cards, onSave) {
  const ids = cards.map((p) => p.id)
  const [state, setState] = useState(null) // { order, id (lifted), selected, stacked: { id: bool } }
  const live = useRef(null) // { id, order, x, y, grabX, grabY, lastSwap }
  const suppressClickUntil = useRef(0)
  const editing = !!state
  useEffect(() => {
    if (!editing) return
    const onKey = (e) => { if (e.key === 'Escape') setState(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [editing])

  const cardEl = (id) => document.querySelector(`.goal-area [data-goal-id="${id}"]`)
  const follow = () => {
    const d = live.current
    const el = d && cardEl(d.id)
    if (!el) return
    el.style.transform = ''
    const r = el.getBoundingClientRect()
    el.style.transform = `translate(${d.x - d.grabX - r.left}px, ${d.y - d.grabY - r.top}px) scale(1.04)`
  }
  useLayoutEffect(follow)

  const onPointerDown = (e) => {
    if (e.button !== 0 || live.current || e.target.closest('.rings-toggle')) return
    const el = e.target.closest('[data-goal-id]')
    if (!el) return
    const id = Number(el.dataset.goalId)
    const startX = e.clientX, startY = e.clientY
    let x = startX, y = startY
    const preventScroll = (ev) => ev.preventDefault()
    const begin = () => {
      timer = null
      const r = el.getBoundingClientRect()
      const order = state?.order ?? ids
      live.current = { id, order, x, y, grabX: x - r.left, grabY: y - r.top, lastSwap: null }
      if (!editing) navigator.vibrate?.(10)
      document.addEventListener('touchmove', preventScroll, { passive: false })
      setState((st) => ({ stacked: {}, ...st, order, id, selected: id }))
    }
    // Already rearranging: picked up straight away. Otherwise only a long press starts it.
    let timer = editing ? null : setTimeout(begin, LONG_PRESS_MS)
    const onMove = (ev) => {
      x = ev.clientX
      y = ev.clientY
      const d = live.current
      if (!d) {
        if (timer && Math.hypot(x - startX, y - startY) > PRESS_SLOP) end()
        return
      }
      d.x = x
      d.y = y
      follow()
      const over = document.elementsFromPoint(x, y).map((n) => n.closest?.('.goal-area [data-goal-id]')).find((n) => n && Number(n.dataset.goalId) !== id)
      const overId = over ? Number(over.dataset.goalId) : null
      // Not swapped back with the card it just traded places with until the finger has left it,
      // or cards of different heights would trade back and forth under it.
      if (overId == null) d.lastSwap = null
      else if (overId !== d.lastSwap) {
        d.lastSwap = overId
        const order = d.order.filter((o) => o !== id)
        order.splice(order.indexOf(overId), 0, id)
        d.order = order
        setState((st) => ({ ...st, order }))
      }
    }
    const end = () => {
      if (timer) clearTimeout(timer)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      document.removeEventListener('touchmove', preventScroll)
      const d = live.current
      if (!d) return
      const el = cardEl(id)
      if (el) el.style.transform = ''
      live.current = null
      suppressClickUntil.current = Date.now() + 400
      setState((st) => st && { ...st, order: d.order, id: null })
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    if (editing) {
      e.preventDefault()
      begin()
    }
  }

  /** Stacked as switched here, else the language's saved choice; null = not picked. */
  const stackedOf = (p) => state?.stacked?.[p.id] ?? p.ringsStacked ?? null

  return {
    order: state?.order ?? null,
    id: state?.id ?? null,
    selected: state?.selected ?? null,
    editing,
    stackedOf,
    /** Flips the card between full width, rings side by side ([wide] now), and half, stacked. */
    toggleStacked: (p, wide) => setState((st) => st && { ...st, stacked: { ...st.stacked, [p.id]: wide } }),
    confirm: () => {
      const order = state?.order && state.order.join(',') !== ids.join(',') ? state.order : null
      const stacked = Object.fromEntries(Object.entries(state?.stacked ?? {})
        .filter(([id, v]) => cards.find((p) => p.id === Number(id))?.ringsStacked !== v))
      if (order || Object.keys(stacked).length) onSave(order, stacked)
      setState(null)
    },
    handlers: {
      class: `goal-area ${editing ? 'editing' : ''}`,
      onPointerDown,
      // A long press (or anything but the rings button while rearranging) doesn't also open the
      // card or start a ring's timer when it's let go.
      onClickCapture: (e) => {
        if (e.target.closest('.rings-toggle')) return
        if (editing || Date.now() < suppressClickUntil.current) { e.stopPropagation(); e.preventDefault() }
      },
      onContextMenu: (e) => { if (e.target.closest('[data-goal-id]')) e.preventDefault() },
    },
  }
}

/** Home's side menu (the phone's HomeDrawerScaffold): the app's title in Home's own style, then
 *  Stats and All entries (each its own page) with the app's icon badges - [current] marks the one
 *  it's open over, [active] is the playing language for that title style. A tap outside or Escape
 *  closes it. Opening it blurs the page behind, fades the title in and floats the items in one after
 *  another (styles.css .side-menu*), like the phone. */
export function HomeMenu({ nav, onClose, current = null, active = null }) {
  const s = useStore()
  const light = !isDarkFor(s.settings.uiColorPreset)
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const go = (tab) => { onClose(); if (tab !== current) nav('entries', { tab }) }
  return (
    <div class="side-menu-scrim" onClick={onClose}>
      <nav class="side-menu" onClick={(e) => e.stopPropagation()}>
        <div class="side-menu-head">
          <Title mode={s.settings.titleStyleMode} active={active} light={light} />
          <div class="version">web ⚡</div>
        </div>
        <button class={`side-menu-item ${current === 'entries' ? 'on' : ''}`} style="--i:0" onClick={() => go('entries')}><span class="badge-ico"><Icon name="list" size={22} /></span>Entries</button>
        <button class={`side-menu-item ${current === 'stats' ? 'on' : ''}`} style="--i:1" onClick={() => go('stats')}><span class="badge-ico"><Icon name="bar_chart" size={22} /></span>Stats</button>
      </nav>
    </div>
  )
}

/** The redesign's This week (the phone's WeekStrip): a thin bar per goal day on one hairline, oldest to today,
 *  only today in full colour, each bar stacked by language in its colour and scaled to the week's biggest day, the day's letter and total
 *  under it. Finished immersion only (no music, no Anki), like the phone. */
function WeekStrip({ now, light }) {
  const s = useStore()
  const todayStart = goalDayStart(now)
  const starts = [6, 5, 4, 3, 2, 1, 0].map((k) => addDays(todayStart, -k))
  const langs = s.profiles.filter((p) => !p.isAnki)
  const days = starts.map((start, i) => {
    const end = starts[i + 1] ?? Infinity
    const by = new Map()
    for (const e of s.entries) {
      if (e.endTimeMillis == null || e.startTimeMillis < start || e.startTimeMillis >= end || !counts(e.contentType, e.languageProfileId)) continue
      by.set(e.languageProfileId, (by.get(e.languageProfileId) || 0) + durationOf(e, now))
    }
    const parts = langs.filter((p) => by.get(p.id)).map((p) => [p, by.get(p.id)])
    return { start, parts, total: parts.reduce((t, [, ms]) => t + ms, 0) }
  })
  const most = Math.max(1, ...days.map((d) => d.total))
  return (
    <div class="week-strip">
      <div class="section-header home-section" style="margin:20px 0 10px">This week</div>
      <div class="ws-days">
        {days.map((d, i) => (
          <div key={d.start} class={`ws-day ${i === 6 ? 'today' : ''}`}>
            <div class="ws-bar">{d.total > 0 && <div style={{ height: `${Math.max(6, (d.total / most) * 100)}%` }}>
              {[...d.parts].reverse().map(([p, ms]) => <div key={p.id} style={{ flex: ms, background: p.colorHex }} />)}
            </div>}</div>
            <span class="ws-letter">{new Date(d.start).toLocaleDateString(undefined, { weekday: 'narrow' })}</span>
            <span class="ws-total">{d.total ? formatHm(d.total, true) : ''}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

/** A language on the redesign's Home without a card (the phone's QuietGoalLines): its name, then a line per
 *  goal - its icon (tap to start or stop that timer), a thin bar in the language's colour, "32m / 1h" and the
 *  streak - over a rule. Plain on purpose: the figures are what's read, so they line up in one column. */
/** StreakBadge as two fixed columns for Folio's lines (the phone's StreakColumns): the running streak, then the record. */
function StreakColumns({ streak }) {
  const cur = streak.current > 0
  const rec = cur ? streak.current < streak.record : true
  return (
    <span class="streak-cols">
      <span class="sc-cur">{cur && <><span style="font-size:12px">🔥</span><span class="cur">{streak.current}d</span></>}</span>
      <span class="sc-rec">{rec && <><Icon name="emoji_events" size={12} color="var(--on-surface-variant)" /><span class="rec">{streak.record}d</span></>}</span>
    </span>
  )
}

/** "+1h 2m 3s", the session running now (the phone's sessionClock). */
function sessionClock(ms) {
  const t = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60
  return h > 0 ? `${h}h ${m}m ${sec}s` : m > 0 ? `${m}m ${sec}s` : `${sec}s`
}

/** The session running now beside the total, in the language's colour - holding its last figure and colour while
 *  it fades out. */
function SessionPlus({ running, now, profile, light }) {
  const session = running.filter((e) => e.languageProfileId != null && e.contentType !== LISTENING).sort((a, b) => b.startTimeMillis - a.startTimeMillis)[0]
  const last = useRef({ text: '', color: '' })
  // Only this stretch: a session resumed after a pause counts from the resume.
  const from = session ? Math.max(session.startTimeMillis, resumedAt(session.id) ?? 0) : 0
  if (session && profile) last.current = { text: '+' + sessionClock(now - from), color: light ? deepened(profile.colorHex, 0.42) : profile.colorHex }
  return <span class={`session-plus ${session && profile ? 'on' : ''}`} style={{ color: last.current.color }}>{last.current.text}</span>
}

function GoalLines({ profile, now, running, light, lifted, selected, onOpen }) {
  const s = useStore()
  const todayStart = goalDayStart(now)
  const todayOf = (type) => s.entries.reduce((t, e) => (e.languageProfileId === profile.id && fillsGoal(type, e.contentType) && e.startTimeMillis >= todayStart ? t + durationOf(e, now) : t), 0)
  const isActive = (type) => running.some((e) => e.languageProfileId === profile.id && fillsGoal(type, e.contentType))
  // Anything of this language running - listening, reading, Study or one of the user's categories (music has no language).
  const active = running.some((e) => e.languageProfileId === profile.id)
  const stops = gradientStops(profile)
  const grey = s.settings.goalCardStyleMode === 'GREY_TINT'
  const ink = grey ? 'var(--on-surface)' : light ? deepened(profile.colorHex, 0.42) : profile.colorHex
  const bar = grey ? 'var(--on-surface)' : stops && stops.length > 1 ? `linear-gradient(90deg, ${stops.join(', ')})` : profile.colorHex
  // The name keeps the language's colour in every card style, Grey tint included (the phone's nameTextStyle).
  const nameStyle = stops && stops.length > 1
    ? { backgroundImage: `linear-gradient(90deg, ${stops.map((c) => (light ? deepened(c, 0.42) : c)).join(', ')})`, WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent' }
    : { color: light ? deepened(profile.colorHex, 0.42) : profile.colorHex }
  const goals = [[PODCAST, listeningGoalOf(profile)], [READING, readingGoalOf(profile)], [GENERAL, generalGoalOf(profile)], [ANKI, ankiGoalOf(profile)],
    ...categoryGoals(s, profile).map(([c, g]) => [customType(c.id), g])].filter(([, g]) => g > 0)
  // The panel takes the normal look's card treatment (as GoalCard, asked for 2026-11-16): the language's colour,
  // dimmed by the card style and brighter while it plays, outlined only then; tinted glass with Glass on (glass.css).
  const multi = stops && stops.length > 1
  const [sat, val] = active ? [0.9, 0.32] : [0.6, 0.18]
  const bg = grey ? undefined : multi
    ? `linear-gradient(135deg, ${stops.map((c) => dimColor(c, sat, val, light)).join(', ')})`
    : dimColor(profile.colorHex, sat, val, light)
  const outline = active ? (grey ? 'var(--block-line)' : withAlpha(profile.colorHex, 0.6)) : 'transparent'
  const tint = grey ? {} : glassTintVars(multi ? stops : [profile.colorHex])
  return (
    <div class={`goal-lines ${lifted ? 'lifted' : ''} ${selected ? 'selected' : ''} ${active ? 'live' : ''} ${grey ? '' : 'tinted'}`} data-goal-id={profile.id}
      style={{ '--lang': ink, background: bg, borderColor: outline, ...tint }} onClick={onOpen} role="button">
      <div class="gl-name"><span class="ellipsis" style={nameStyle}>{profile.name}</span>{active && <span class="gl-live"><i />live</span>}</div>
      {goals.map(([type, goal]) => {
        const ms = todayOf(type)
        const goalMs = goal * 60000
        const on = isActive(type)
        const met = ms >= goalMs // reached: the figure in the language's colour, a check before it (the icon always is)
        return (
          <div key={type} class={`gl-row ${on ? 'on' : ''}`}>
            {/* Not a button (2026-11-19): a tap anywhere on the panel opens its goals, like the phone. */}
            <span class="gl-icon"><TypeIcon type={type} size={18} color={ink} /></span>
            <div class="gl-track-host">
              <div class="gl-track"><div style={{ width: `${Math.min(100, (ms / goalMs) * 100)}%`, background: bar }} /></div>
              <LineBurst met={met} colors={grey ? ['var(--on-surface)'] : stops && stops.length > 1 ? stops : [profile.colorHex]} />
            </div>
            {/* Fixed columns, as the phone (2026-11-23): what's done right-aligned so the "/" lines up down Home, then the
                goal; then the running streak and the record in a column each. */}
            <span class={`gl-figure ${met ? 'met' : ''}`}>{met && <Icon name="check" size={15} color="var(--lang)" />}{formatHm(ms)}</span>
            <span class="gl-goal">&nbsp;/ {formatHm(goalMs, true)}</span>
            <span class="gl-streak"><StreakColumns streak={computeStreak(dailyTotalsFor(s.entries, profile.id, type, now), goalMs, now)} /></span>
          </div>
        )
      })}
    </div>
  )
}

function GoalCard({ profile, now, running, light, wide, lifted, selected, stacked, onToggleStacked, onOpen }) {
  const s = useStore()
  const todayStart = goalDayStart(now) // goal days run from 4 AM
  const todayOf = (type) => s.entries.reduce((t, e) => (e.languageProfileId === profile.id && fillsGoal(type, e.contentType) && e.startTimeMillis >= todayStart ? t + durationOf(e, now) : t), 0)
  const isActive = (type) => running.some((e) => e.languageProfileId === profile.id && fillsGoal(type, e.contentType))
  // Anything of this language running - listening, reading, Study or one of the user's categories (music has no language).
  const active = running.some((e) => e.languageProfileId === profile.id)
  const stops = gradientStops(profile)
  const multi = stops && stops.length > 1
  const grey = s.settings.goalCardStyleMode === 'GREY_TINT'
  const [sat, val] = active ? [0.9, 0.32] : [0.6, 0.18]
  const bg = grey ? 'var(--surface)' : multi
    ? `linear-gradient(135deg, ${stops.map((c) => dimColor(c, sat, val, light)).join(', ')})`
    : dimColor(profile.colorHex, sat, val, light)
  const outline = active ? (grey ? 'var(--block-line)' : withAlpha(profile.colorHex, 0.6)) : 'transparent'
  // The redesign (quiet.css): only the language being tracked takes a little of its colour.
  const wash = grey || !active ? undefined : multi ? `linear-gradient(135deg, ${stops.map((c) => withAlpha(c, 0.12)).join(', ')})` : withAlpha(profile.colorHex, 0.12)
  const nameStyle = multi
    ? { backgroundImage: `linear-gradient(90deg, ${stops.map((c) => (light ? deepened(c, 0.42) : c)).join(', ')})`, WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent' }
    : { color: light ? deepened(profile.colorHex, 0.42) : profile.colorHex }
  // Glass (glass.css): the language's own colour, deeper while it's being tracked.
  const stainAlpha = active ? 0.42 : 0.24
  const stain = grey ? undefined : multi ? `linear-gradient(135deg, ${stops.map((c) => withAlpha(c, stainAlpha)).join(', ')})` : withAlpha(profile.colorHex, stainAlpha)
  const tint = grey ? {} : glassTintVars(multi ? stops : [profile.colorHex])
  const iconColor = light ? '#000' : '#fff'
  // Anki is a third mode, with its own goal - never part of the General one (it isn't immersion).
  // Then a ring for each of the user's categories with a goal here, in the categories' order.
  const rings = [[PODCAST, listeningGoalOf(profile)], [READING, readingGoalOf(profile)], [GENERAL, generalGoalOf(profile)], [ANKI, ankiGoalOf(profile)],
    ...categoryGoals(s, profile).map(([c, g]) => [customType(c.id), g])]
    .filter(([, g]) => g > 0)
  return (
    <div class={`goal-card ${wide ? 'wide' : ''} ${lifted ? 'lifted' : ''} ${selected ? 'selected' : ''} ${stacked ? 'stacked' : ''} ${active ? 'live' : ''} ${grey ? '' : 'tinted'}`}
      data-goal-id={profile.id} style={{ background: bg, borderColor: outline, '--goal-wash': wash, '--goal-stain': stain, ...tint, '--lang': grey ? 'var(--on-surface)' : (stops?.[0] || profile.colorHex) }} onClick={onOpen} role="button">
      {onToggleStacked && (
        <button class="rings-toggle" title={wide ? 'Rings stacked' : 'Rings side by side'} onClick={(ev) => { ev.stopPropagation(); onToggleStacked() }}>
          <Icon name="screen_rotation" size={20} />
        </button>
      )}
      <div class="name" style={nameStyle}>{profile.name}</div>
      <div class="rings">
      {rings.map(([type, goal]) => {
        const ms = todayOf(type)
        const on = isActive(type)
        // Rings aren't play buttons (taken out 2026-11-19, like the phone): a tap opens the card's goals.
        if (!goal) {
          return (
            <div key={type} class={`ring-stat ${on ? 'on' : ''}`}>
              <div style="width:64px;height:64px;display:grid;place-items:center"><TypeIcon type={type} size={40} color={profile.colorHex} style={active ? { animation: 'pulse-a .9s ease-in-out infinite alternate' } : undefined} /></div>
              <span class="val">{formatHm(ms)}</span>
            </div>
          )
        }
        const goalMs = goal * 60000
        return (
          <div key={type} class={`ring-stat ${on ? 'on' : ''}`}>
            <Ring size={64} progress={ms / goalMs} color={profile.colorHex} stops={stops} ringStyle={s.settings.ringStyle} iconType={type} iconColor={iconColor} active={isActive(type)} light={light} />
            <span class="val">{formatHm(ms)} / {formatHm(goalMs, true)}</span>
            <StreakBadge streak={computeStreak(dailyTotalsFor(s.entries, profile.id, type, now), goalMs, now)} />
          </div>
        )
      })}
      </div>
    </div>
  )
}

function GoalEditDialog({ profile, onClose, onAdd, onSettings }) {
  const categories = useStore().settings.customCategories || []
  // The user's categories' goals (id -> text), kept for immersion ones while General hides them.
  const [custom, setCustom] = useState(() => Object.fromEntries(categories.map((c) => [c.id, String(profile.customGoals?.[c.id] || 0)])))
  const [listen, setListen] = useState(String(profile.podcastGoalMinutes))
  const [read, setRead] = useState(String(profile.readingGoalMinutes))
  const [anki, setAnki] = useState(String(profile.ankiGoalMinutes || 0))
  const [general, setGeneral] = useState(!!profile.generalGoal)
  // Switching to General the first time starts it at the two separate goals added together.
  const [gen, setGen] = useState(String(profile.generalGoalMinutes || (profile.podcastGoalMinutes || 0) + (profile.readingGoalMinutes || 0)))
  const save = () => {
    upsertProfile({
      ...profile, podcastGoalMinutes: Number(listen) || 0, readingGoalMinutes: Number(read) || 0,
      generalGoal: general, generalGoalMinutes: general ? Number(gen) || 0 : profile.generalGoalMinutes || 0,
      ankiGoalMinutes: Number(anki) || 0,
      customGoals: withCategoryGoals(profile.customGoals, custom),
    })
    onClose()
  }
  const minutes = (value, set) => <input class="input" inputMode="numeric" value={value} onInput={(e) => set(e.currentTarget.value.replace(/\D/g, ''))} />
  // Like the phone's GoalEditDialog: the language and its settings, logging time, then its daily
  // goal, split by a line. Its colour is set in the language's settings (the gear).
  return (
    <Dialog title={<span class="goal-dialog-title"><span class="grow">{profile.name}</span>
      <button class="icon-btn" title="Language settings" onClick={onSettings}><Icon name="settings" /></button></span>}
    onClose={onClose} actions={<>
      <button class="btn text" onClick={onClose}>Cancel</button>
      <button class="btn" onClick={save}>Save</button>
    </>}>
      <div class="col" style="gap:14px">
        <div class="row">
          <button class="btn tonal grow" onClick={() => onAdd(PODCAST)}><TypeLabel type={PODCAST}>Add listening</TypeLabel></button>
          <button class="btn tonal grow" onClick={() => onAdd(READING)}><TypeLabel type={READING}>Add reading</TypeLabel></button>
        </div>
        <>
          <div class="divider goal-dialog-divider" />
          <div class="goal-dialog-section">Daily goal</div>
          <GoalModeChoice general={general} onChange={setGeneral} />
          {general
            ? <label class="field"><TypeLabel type={GENERAL}>General (min)</TypeLabel>{minutes(gen, setGen)}</label>
            : <div class="row">
                <label class="field grow"><TypeLabel type={PODCAST}>Listening (min)</TypeLabel>{minutes(listen, setListen)}</label>
                <label class="field grow"><TypeLabel type={READING}>Reading (min)</TypeLabel>{minutes(read, setRead)}</label>
              </div>}
          {/* Anki's own goal, beside either mode - review isn't immersion. */}
          <label class="field"><TypeLabel type={ANKI}>Study (min)</TypeLabel>{minutes(anki, setAnki)}</label>
          <CategoryGoalFields categories={categories} general={general} values={custom} onChange={(id, v) => setCustom({ ...custom, [id]: v })} />
        </>
      </div>
    </Dialog>
  )
}

/** A minutes field for each of the user's categories (two to a row) - the ones that count as immersion
 *  hidden while the General goal is on (they count toward it then; their values are kept). */
export function CategoryGoalFields({ categories, general, values, onChange }) {
  const shown = categories.filter((c) => !(general && c.immersion))
  if (!shown.length) return null
  return (
    <div class="category-goals">
      {shown.map((c) => (
        <label key={c.id} class="field"><TypeLabel type={customType(c.id)}><span class="ellipsis">{c.name} (min)</span></TypeLabel>
          <input class="input" inputMode="numeric" value={values[c.id] ?? '0'} onInput={(e) => onChange(c.id, e.currentTarget.value.replace(/\D/g, ''))} /></label>
      ))}
    </div>
  )
}

/** [goals] (a language's customGoals) with the edited [values] (category id -> text) put in - other ids
 *  (a category deleted elsewhere, say) kept as they were. */
export function withCategoryGoals(goals, values) {
  const next = { ...(goals || {}) }
  for (const [id, v] of Object.entries(values)) next[id] = Number(v) || 0
  return cleanCustomGoals(next)
}

/** What Momentum is and what it's for (HomeScreen.kt GoldenStreakDialog): on its own glowing stage in
 *  the tier's colours (like the phone's RarityGlowDialog), a solid card rimmed in them with the day
 *  count as a medallion across its top edge, the tier reached and how far the next is, today's hour
 *  (white flashes run through the bar while immersion is tracked), and the days each tier takes. */
function GoldenStreakDialog({ days, todayMillis, immersing, onClose }) {
  const tier = momentumTier(days)
  const next = nextMomentumTier(tier)
  const toGo = next && next.minDays - days
  const pct = Math.min(1, todayMillis / GOLDEN_DAILY_MILLIS)
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return createPortal(
    <div class={`card-stage momentum-stage tier-${tier?.id || 'bronze'}`} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="card-stage-inner">
        <div class="glow-pools" style={{ '--p': 'var(--tier)', '--s': 'var(--tier-pale)' }}><i class="a" /><i class="b" /></div>
        <div class="col" style="position:relative;gap:16px">
          <div class="momentum-card">
            {/* The day count, large and centred across the card's top edge - the one thing to see first. */}
            <div class={`momentum-badge ${tier ? 'lit' : ''}`} role="img" aria-label={`${days} day${days === 1 ? '' : 's'} of momentum`}>
              <span class="n">{days}</span><span class="unit">{days === 1 ? 'day' : 'days'}</span>
            </div>
            <div class="title-large" style="display:flex;align-items:center;justify-content:center;gap:6px;font-weight:700"><Bolt tier={tier?.id} muted={!tier} /> Momentum</div>
            <div style={{ marginTop: '4px', fontWeight: 600, fontSize: '14px', color: tier ? 'var(--tier-ink)' : 'var(--on-surface-variant)' }}>
              {[tier?.name, next ? `${toGo} more day${toGo === 1 ? '' : 's'} to ${next.name}` : 'The top tier'].filter(Boolean).join(', ')}
            </div>
            <div class="momentum-bar"><div class={immersing ? 'flashing' : ''} style={{ width: `${pct * 100}%` }} /></div>
            <div class="muted" style="font-size:12px;margin-top:4px">Today: {formatHm(todayMillis)} of {formatHm(GOLDEN_DAILY_MILLIS)}</div>
            <div style="margin-top:16px;width:100%;text-align:left"><MomentumTierTable current={tier} topTierFirst showHolo={false} /></div>
          </div>
          <button class="glow-pill-soft momentum-close" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

/** "Add a session", laid out like the phone's StartManualEntryDialog: recent sessions to copy or
 *  start, a band for type + language + title, a band for when and how long; Save logs a length
 *  that already happened, Start (no length) runs a live timer. */
const RECENT_SESSIONS_PREVIEW_COUNT = 3
const MAX_RECENT_MANUAL_SESSIONS = 8
const QUICK_DURATION_MINUTES = [15, 30, 45, 60, 90, 120]

export function ManualSessionDialog({ initialType, initialProfileId, onClose }) {
  const s = useStore()
  // Anki is a mode of each language, like listening and reading.
  const languages = s.profiles.filter((p) => !p.isAnki).sort((a, b) => a.sortOrder - b.sortOrder)
  const allowUncategorized = s.settings.logUncategorized
  const fixedLanguage = initialProfileId != null ? languages.find((p) => p.id === initialProfileId) || null : null
  const [type, setType] = useState(initialType || PODCAST)
  const [profileId, setProfileId] = useState(() =>
    (initialProfileId != null && languages.some((p) => p.id === initialProfileId) ? initialProfileId : null) ??
    languages.find((p) => p.isMain)?.id ?? (allowUncategorized ? null : languages[0]?.id ?? null))
  const [title, setTitle] = useState('')
  const [h, setH] = useState('')
  const [m, setM] = useState('')
  const [day, setDay] = useState(dayStart(Date.now()))
  const [picked, setPicked] = useState(null)
  const [expanded, setExpanded] = useState(false)
  const [removing, setRemoving] = useState(null)
  const showRecent = s.settings.showRecentManualSessions !== false
  const scroller = useRef(null)
  const today = dayStart(Date.now())
  const millis = hmToMillis(h, m)
  const isPast = day < today

  // Newest first, one per title + type + language, like HomeViewModel.recentManualSessions.
  // Opened from a language's goal card, only that language's.
  const presets = useMemo(() => {
    const seen = new Set()
    const out = []
    for (const e of [...s.entries].sort((a, b) => b.startTimeMillis - a.startTimeMillis)) {
      if (!e.isManual) continue
      if (initialProfileId != null && e.languageProfileId !== initialProfileId) continue
      const key = `${e.mediaTitle}|${e.contentType}|${e.languageProfileId}`
      if (seen.has(key)) continue
      seen.add(key)
      // Removed from the list with its logs kept: gone until it's logged again after that.
      if (isHiddenManualSession(e, s.settings.hiddenManualSessions)) continue
      out.push({ key, title: e.mediaTitle, type: e.contentType, profileId: e.languageProfileId })
      if (out.length >= MAX_RECENT_MANUAL_SESSIONS) break
    }
    return out
  }, [s.entries, s.settings.hiddenManualSessions, initialProfileId])

  const canSubmit = millis > 0 || !isPast
  const submit = () => {
    if (!canSubmit) return
    const name = s.profiles.find((p) => p.id === profileId)?.name ?? 'Uncategorized'
    const t = title.trim() || `Manual ${name} session`
    if (millis > 0) {
      logCompletedManualEntry(type, profileId, t, millis, day)
      toast(`${formatHm(millis)} logged`)
    } else {
      startTimer(type, profileId, t)
    }
    onClose()
  }
  const scrollTo = (bottom) => requestAnimationFrame(() => {
    const el = scroller.current
    if (el) el.scrollTo({ top: bottom ? el.scrollHeight : 0, behavior: 'smooth' })
  })
  const usePreset = (p) => {
    setPicked(p)
    setType(p.type)
    setProfileId(p.profileId)
    setTitle(p.title)
    scrollTo(true)
  }
  const pickType = (t) => { setType(t); setPicked(null) }
  const [creatingCategory, setCreatingCategory] = useState(false)
  const pickLang = (id) => { setProfileId(id); setPicked(null) }
  const saving = millis > 0 || isPast
  const visible = expanded ? presets : presets.slice(0, RECENT_SESSIONS_PREVIEW_COUNT)

  return (
    <Dialog title={fixedLanguage ? `Add a session for ${fixedLanguage.name}` : 'Add a session'} sheet={false} normalLook onClose={onClose} actions={<>
      <button class="btn text" onClick={onClose}>Cancel</button>
      <button class="btn" disabled={!canSubmit} onClick={submit}><Icon name={saving ? 'check' : 'play_arrow'} size={18} />{saving ? 'Save' : 'Start'}</button>
    </>}>
      <div ref={scroller} class="manual-body">
        {presets.length > 0 && (
          <div class="col" style="gap:4px">
            <div class="row" style="align-items:center">
              <div class="label-large grow">Recent sessions</div>
              <ToggleRecent show={showRecent} count={presets.length} />
            </div>
            {showRecent && <>
            <div class="muted small" style="padding-bottom:4px">Select or hit play</div>
            <div class="col" style="gap:8px">
              {visible.map((p) => (
                <RecentSessionRow key={p.key} preset={p} profile={profileById(p.profileId)} selected={picked?.key === p.key}
                  onClick={() => usePreset(p)}
                  onLongPress={() => setRemoving(p)}
                  onPlay={() => { startTimer(p.type, p.profileId, p.title); onClose() }} />
              ))}
            </div>
            {presets.length > RECENT_SESSIONS_PREVIEW_COUNT && (
              <button class="btn text show-more" onClick={() => setExpanded(!expanded)}>
                {expanded ? 'Show less' : `Show ${presets.length - RECENT_SESSIONS_PREVIEW_COUNT} more`}
                <Icon name={expanded ? 'keyboard_arrow_up' : 'keyboard_arrow_down'} size={18} />
              </button>
            )}
            </>}
          </div>
        )}
        {presets.length > 0 && <div class="hr" />}
        {removing && <RemoveRecentDialog title={removing.title} type={removing.type} profileId={removing.profileId}
          onDone={() => { if (picked?.key === removing.key) setPicked(null) }} onClose={() => setRemoving(null)} />}
        <div class="section-band primary">
          <div class="form-group">
            <div class="form-label">Type</div>
            <div class="type-pills">
              <TypePill type={PODCAST} label="Listening" selected={type === PODCAST} onClick={() => pickType(PODCAST)} />
              <TypePill type={READING} label="Reading" selected={type === READING} onClick={() => pickType(READING)} />
              <TypePill type={ANKI} label="Study" selected={type === ANKI} onClick={() => pickType(ANKI)} />
              {/* The user's own categories after them, wrapping into rows of three. */}
              {(s.settings.customCategories || []).map((c) => (
                <TypePill key={c.id} type={customType(c.id)} label={c.name} selected={type === customType(c.id)} onClick={() => pickType(customType(c.id))} />
              ))}
              {/* Make one on the spot: saved, it's the one picked. */}
              <button class="type-pill" onClick={() => setCreatingCategory(true)}><Icon name="add" size={22} /><span class="ellipsis">New</span></button>
            </div>
            {creatingCategory && <NewCategoryDialog onClose={() => setCreatingCategory(false)}
              onCreated={(c) => { setCreatingCategory(false); pickType(customType(c.id)) }} />}
          </div>
          {/* Opened from a language's goal card, it's that language (named in the title): no picker. */}
          {!fixedLanguage && (
            <div class="form-group">
              <div class="form-label">Language</div>
              <div class="chips">
                {languages.map((p) => (
                  <LanguageFilterChip key={p.id} profile={p} selected={profileId === p.id} onClick={() => pickLang(p.id)} />
                ))}
                {(allowUncategorized || languages.length === 0) && (
                  <LanguageFilterChip profile={UNCATEGORIZED_CHIP} selected={profileId == null} onClick={() => pickLang(null)} />
                )}
              </div>
            </div>
          )}
          <div class="title-field">
            <Icon name="edit" size={20} />
            <input placeholder="Title (optional)" aria-label="Title (optional)" value={title} onInput={(e) => { setTitle(e.currentTarget.value); setPicked(null) }} onKeyDown={(e) => e.key === 'Enter' && submit()} />
            {title && <button class="icon-btn" aria-label="Clear title" onClick={() => { setTitle(''); setPicked(null) }}><Icon name="close" size={20} /></button>}
          </div>
        </div>
        <div class="section-band secondary">
          {picked && <SelectedSessionBanner preset={picked} profile={profileById(picked.profileId)} onChange={() => scrollTo(false)} />}
          <div class="form-group">
            <div class="form-label">When</div>
            <DayChips today={today} selected={day} onSelect={setDay} />
          </div>
          <div class="form-group">
            <div class="form-label">How long</div>
            <div class="chips">
              {QUICK_DURATION_MINUTES.map((min) => {
                const ms = min * 60000
                const on = millis === ms
                return (
                  <button key={min} class={`chip ${on ? 'on' : ''}`} onClick={() => {
                    if (on) { setH(''); setM('') } else { setH(min >= 60 ? String(Math.floor(min / 60)) : ''); setM(min % 60 === 0 && min >= 60 ? '' : String(min % 60)) }
                  }}>{on && <Icon name="check" size={18} />}{formatHm(ms, true)}</button>
                )
              })}
            </div>
            <DurationInput hours={h} minutes={m} onHours={setH} onMinutes={setM} />
            {millis > 0 && <div class="muted small">= {formatHm(millis)}</div>}
            {millis === 0 && <div class={`small ${isPast ? 'err' : 'muted'}`}>{isPast ? 'Enter how long to log a past day' : 'Leave blank to start a live timer instead'}</div>}
          </div>
        </div>
      </div>
    </Dialog>
  )
}

/** The "no language" chip: shaped like the languages beside it, in neutral grey (the phone's UNCATEGORIZED_CHIP_HEX). */
const UNCATEGORIZED_CHIP = { name: 'Uncategorized', colorHex: '#9E9EA8' }

const stopsOf = (p) => (p?.gradientColors ? p.gradientColors.split(',').map((x) => x.trim()).filter(Boolean) : null)
const UNRESOLVED_GRAY = '#9E9EA8'

/** A session's colours as the phone's RecentSessionRow draws them: [ink] for icons on this page,
 *  [outline]/[fill] brushes for the row. */
function sessionColors(profile, selected, alphaLight, alphaDark) {
  const light = !isDarkFor(getState().settings.uiColorPreset)
  const base = profile?.colorHex || UNRESOLVED_GRAY
  const stops = stopsOf(profile) || [base, base]
  const fillA = light ? alphaLight : alphaDark
  const grad = (cs) => `linear-gradient(90deg, ${cs.join(', ')})`
  const ink = light ? deepened(base, 0.42) : base
  return {
    light, ink,
    fill: grad(stops.map((c) => withAlpha(c, fillA))),
    outline: grad(stops.map((c) => withAlpha(c, selected || light ? 1 : 0.6))),
    inkFill: grad((stopsOf(profile) || [base, base]).map((c) => (light ? deepened(c, 0.42) : c))),
  }
}

/** One recent session: a pick mark, type icon + title, its language, and a square play button -
 *  outlined and washed in that language's colour (thicker and stronger once picked). */
function RecentSessionRow({ preset, profile, selected, onClick, onPlay, onLongPress }) {
  const c = sessionColors(profile, selected, selected ? 0.3 : 0.14, selected ? 0.2 : 0.08)
  const hold = useLongPress(onLongPress)
  return (
    <div class="recent-session" onClick={onClick} {...hold}
      style={{ '--rs-fill': c.fill, '--rs-outline': c.outline, '--rs-w': selected ? '2px' : '1px' }}>
      <span class="pick" title="Use this session"><GradientIcon name={selected ? 'check_circle' : 'radio_button_unchecked'} size={24} ink={c.ink} brush={stopsOf(profile) && c.inkFill} /></span>
      <div class="grow" style="min-width:0">
        <div class="row" style="gap:6px"><TypeIcon type={preset.type} size={16} /><span class="ellipsis rs-title">{preset.title}</span></div>
        <div style="padding-top:4px"><LanguageChip profile={profile} filled={false} /></div>
      </div>
      <button class="square-btn" title="Start now" style={{ color: c.ink, background: withAlpha(c.ink, 0.16) }}
        onClick={(ev) => { ev.stopPropagation(); onPlay() }}><Icon name="play_arrow" size={22} /></button>
    </div>
  )
}

/** Held down (or right-clicked), a recent session asks to be taken out of the list - see
 *  RemoveRecentDialog. A press on its own play button doesn't count, and the click that ends a
 *  long press is swallowed. */
function useLongPress(onLong) {
  const timer = useRef(0)
  const fired = useRef(false)
  const clear = () => clearTimeout(timer.current)
  const fire = () => { fired.current = true; navigator.vibrate?.(20); onLong() }
  return {
    onPointerDown: (e) => {
      fired.current = false
      clear()
      if (e.button || e.target.closest('.square-btn')) return
      timer.current = setTimeout(fire, 500)
    },
    onPointerUp: clear,
    onPointerLeave: clear,
    onPointerCancel: clear,
    onContextMenu: (e) => { e.preventDefault(); clear(); if (!fired.current) fire() },
    onClickCapture: (e) => { if (fired.current) { e.stopPropagation(); e.preventDefault(); fired.current = false } },
  }
}

/** Taking a recent session out of the list (the phone's StartManualEntryDialog does the same):
 *  keep the time already logged under it, or delete those logs too. */
function RemoveRecentDialog({ title, type, profileId, onDone, onClose }) {
  const remove = (deleteLogs) => {
    removeRecentManualSession(title, type, profileId, deleteLogs)
    toast(deleteLogs ? 'Removed, with its logs' : 'Removed from recent sessions')
    onDone?.()
    onClose()
  }
  return (
    <Dialog title="Remove from recent sessions?" sheet={false} onClose={onClose} actions={<>
      <button class="btn text" onClick={onClose}>Cancel</button>
      <button class="btn text danger" onClick={() => remove(true)}>Delete logs</button>
      <button class="btn" onClick={() => remove(false)}>Keep logs</button>
    </>}>
      <p class="muted" style="margin:0">“{title}” won't be offered here any more. Keep the time already logged under it, or delete those logs too?</p>
    </Dialog>
  )
}

/** The picked recent session, at the top of When / How long, with a way back up to pick another. */
function SelectedSessionBanner({ preset, profile, onChange }) {
  const c = sessionColors(profile, true, 0.3, 0.2)
  return (
    <div class="recent-session banner" style={{ '--rs-fill': c.fill, '--rs-outline': c.outline, '--rs-w': '2px' }}>
      <GradientIcon name="check_circle" size={20} ink={c.ink} brush={stopsOf(profile) && c.inkFill} />
      <div class="grow" style="min-width:0;padding-left:12px">
        <div class="muted" style="font-size:11px;font-weight:500;letter-spacing:.5px">Selected session</div>
        <div class="row" style="gap:6px"><TypeIcon type={preset.type} size={16} /><span class="ellipsis rs-title" style="font-weight:600">{preset.title}</span></div>
        <div style="padding-top:4px"><LanguageChip profile={profile} filled={false} /></div>
      </div>
      <button class="btn text" onClick={onChange}>Change</button>
    </div>
  )
}

/** An icon painted with a gradient (the phone's GradientIcon) or a single colour. */
function GradientIcon({ name, size, ink, brush }) {
  if (!brush) return <Icon name={name} size={size} color={ink} />
  return <span style={{ width: size, height: size, flex: 'none', display: 'inline-block', background: brush,
    WebkitMask: `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'>${ICONS[name]}</svg>`)}") center / contain no-repeat`,
    mask: `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'>${ICONS[name]}</svg>`)}") center / contain no-repeat` }} />
}

/** Icon-only content-type toggle (the phone's ContentTypeIconButton). */
/** A session type in the form: its icon over its name, one of a row sharing the band's width
 *  (the phone's TypePill). */
function TypePill({ type, label, selected, onClick }) {
  return <button class={`type-pill ${selected ? 'on' : ''}`} aria-pressed={selected} onClick={onClick}><TypeIcon type={type} size={22} /><span class="ellipsis">{label}</span></button>
}

/** Today, Yesterday, a chip for an older picked day, then a calendar button (the app's own
 *  DayPicker, with the days you've already logged marked). */
function DayChips({ today, selected, onSelect }) {
  const s = useStore()
  const [open, setOpen] = useState(false)
  const recent = [today, dayStart(addDays(today, -1))]
  const days = recent.includes(selected) ? recent : [...recent, selected]
  const label = (d) => (d === today ? 'Today' : d === recent[1] ? 'Yesterday' : new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }))
  const logged = useMemo(() => {
    const set = new Set()
    for (const e of s.entries) if (counts(e.contentType, e.languageProfileId)) set.add(dayStart(e.startTimeMillis))
    return set
  }, [s.entries, open])
  return (
    <div class="chips" style="align-items:center">
      {days.map((d) => <button key={d} class={`chip ${d === selected ? 'on' : ''}`} onClick={() => onSelect(d)}>{d === selected && <Icon name="check" size={18} />}{label(d)}</button>)}
      <button class="icon-btn" style="width:40px;height:40px" title="Pick a date" onClick={() => setOpen(true)}><Icon name="calendar_month" size={24} /></button>
      {open && <DayPicker selected={selected} today={today} logged={logged} onPick={(d) => { onSelect(d); setOpen(false) }} onClose={() => setOpen(false)} />}
    </div>
  )
}
