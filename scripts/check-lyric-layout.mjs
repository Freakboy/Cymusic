// Real lyric component, persistent hooks and a native-list layout/scroll boundary.
import { assert, checks, loadModule } from './native-services-fixture.mjs'

const { check, finish } = checks()
const rows = () => [
	{ index: 0, time: 18, lrc: 'First line after a long intro' },
	{ index: 1, time: 24, lrc: 'Second line' },
	{ index: 2, time: 32, lrc: 'Last line' },
]
const nodes = tree => !tree || typeof tree !== 'object' ? []
	: [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)]
const style = value => Object.assign({}, ...[value].flat(Infinity).filter(Boolean))

function fixture({ lyrics = rows(), playing = true, current = null } = {}) {
	const slots = [], effects = [], scrolls = [], seeks = [], retries = []
	let cursor = 0, dirty = false, mounted = true, list, listKey, native, nativeHeight = 0
	let width = 390, height = 0, fontScale = 1, offset = 0, mode = 'original', fontSize = 1
	let track = { id: 'a', platform: 'tx' }, translationLyrics = [], measuredHeights = []
	const changed = (old, deps) => !old || !deps || deps.some((value, i) => !Object.is(value, old.deps?.[i]))
	const react = {
		createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
		useRef(value) { return slots[cursor++] ??= { current: value } },
		useState(initial) {
			const i = cursor++
			slots[i] ??= { value: typeof initial === 'function' ? initial() : initial }
			return [slots[i].value, next => {
				assert(mounted, 'No updates after unmount')
				const value = typeof next === 'function' ? next(slots[i].value) : next
				if (!Object.is(value, slots[i].value)) { slots[i].value = value; dirty = true }
			}]
		},
		useMemo(fn, deps) {
			const i = cursor++
			if (changed(slots[i], deps)) slots[i] = { value: fn(), deps }
			return slots[i].value
		},
		useCallback(fn, deps) { return react.useMemo(() => fn, deps) },
		useEffect(fn, deps) {
			const i = cursor++
			if (changed(slots[i], deps)) {
				const before = slots[i]
				slots[i] = { deps, cleanup: before?.cleanup }
				effects.push(() => { before?.cleanup?.(); slots[i].cleanup = fn() })
			}
		},
	}
	function scrollToIndex(options) {
		scrolls.push(options)
		// Before onLayout, native does not yet have a usable scroll viewport.
		if (!nativeHeight) return
		const frame = list.props.getItemLayout(list.props.data, options.index)
		const requested = Math.max(0, frame.offset - (options.viewPosition ?? 0) * (height - frame.length)) - (options.viewOffset ?? 0)
		const contentHeight = headerHeight() + lyrics.reduce((sum, _, index) => sum + (measuredHeights[index] ?? 48), 0)
			+ spacerHeight(list.props.ListFooterComponent)
		offset = Math.min(requested, Math.max(0, contentHeight - height))
	}
	const lyricState = () => ({ lyrics, translationLyrics, meta: { offset: 2 } })
	const Lyric = loadModule('src/components/lyric/index.tsx', {
		react,
		'react-native': { StyleSheet: { create: value => value }, View: 'View', Text: 'Text', Pressable: 'Pressable',
			ActivityIndicator: 'Spinner', useWindowDimensions: () => ({ width, height: 844, fontScale }) },
		'@/constants/tokens': {}, '@/hooks/useAppTheme': { useThemeColors: () => ({}) },
		'@/helpers/lyricManager': { useLyricState: lyricState, getLyricState: lyricState,
			useCurrentLyric: () => current, getCurrentLyric: () => current, refreshLyric: async () => {} },
		'@/helpers/trackPlayerIndex': { useCurrentMusic: () => track, seekTo: time => seeks.push(time), play: async () => {},
			nowLyricState: { useValue: () => 'source' }, nowTranslationLyricState: { useValue: () => null },
			lyricsStatusStore: { useValue: () => ({ status: 'available', retryable: false }) } },
		'@/hooks/useDelayFalsy': initial => react.useState(initial),
		'@/store/PersistStatus': { useValue: (key, fallback) => key === 'lyric.displayMode' ? mode
			: key === 'lyric.detailFontSize' ? fontSize : fallback },
		'@/locales/commentsFeature': { t: key => key }, '@/utils/delay': () => new Promise(resolve => retries.push(resolve)),
		'@/utils/trackUtils': { musicIsPaused: value => !value }, '@rntp/player': { useIsPlaying: () => playing },
		'react-native-gesture-handler': { FlatList: 'FlatList' }, '../../utils/rpx': value => value / 2,
		'./lyricItem': 'LyricItem',
	}, { Date: { now: () => 10000 } }).default
	function render() {
		for (let i = 0; i < 20; i++) {
			cursor = 0; dirty = false
			list = nodes(Lyric({})).find(node => node.type === 'FlatList')
			if (list) {
				if (listKey !== list.props.key) {
					offset = 0; measuredHeights = []; nativeHeight = 0; listKey = list.props.key
					native = { scrollToIndex }
				}
				list.props.ref(native)
			}
			while (effects.length) effects.shift()()
			if (!dirty) return list
		}
		throw new Error('Render loop')
	}
	function spacerHeight(component) {
		return nodes(component).reduce((sum, node) => {
			const s = style(node.props.style)
			return sum + (typeof s.height === 'number' ? s.height
				: typeof s.paddingTop === 'string' ? parseFloat(s.paddingTop) * width / 100 : 0)
		}, 0)
	}
	function headerHeight() { return spacerHeight(list.props.ListHeaderComponent) }
	function measure(w = width, h = 320, heights = lyrics.map(() => 48)) {
		width = w; height = h
		render()
		nativeHeight = h
		list.props.onLayout?.({ nativeEvent: { layout: { width, height } } })
		render()
		for (const node of nodes(list.props.ListHeaderComponent))
			node.props.onLayout?.({ nativeEvent: { layout: { height: headerHeight() } } })
		measuredHeights = heights
		lyrics.forEach((item, index) => list.props.renderItem({ item, index }).props.onLayout(index, heights[index]))
		render()
		list.props.onContentSizeChange?.(width, headerHeight() + heights.reduce((a, b) => a + b, 0) + spacerHeight(list.props.ListFooterComponent))
		render()
	}
	render()
	return { render, measure, scrolls, seeks, get list() { return list },
		center(index = 0) { return headerHeight() + measuredHeights.slice(0, index).reduce((a, b) => a + b, 0)
			+ measuredHeights[index] / 2 - offset },
		set current(value) { current = value }, set playing(value) { playing = value },
		set lyrics(value) { lyrics = value }, set track(value) { track = value },
		set mode(value) { mode = value }, set fontSize(value) { fontSize = value }, set fontScale(value) { fontScale = value },
		async finishRetries() { for (const done of retries.splice(0)) done(); await Promise.resolve() },
		unmount() { slots.forEach(slot => slot.cleanup?.()); list?.props.ref(null); mounted = false },
	}
}

await check('intro preview is visible above the middle before the first timestamp, without early highlighting', () => {
	const f = fixture()
	f.measure(390, 320)
	assert(f.center() >= 320 * 0.3 && f.center() <= 320 * 0.5, `First lyric center ${f.center()} is too low in a 320px viewport`)
	assert.equal(f.list.props.renderItem({ item: rows()[0], index: 0 }).props.highlight, false)
	assert.equal(f.scrolls.at(-1).animated, false, 'Initial alignment must not visibly fly up from below')
})
await check('initial positioning waits for native viewport and retries after layout even when current line stays null', () => {
	const f = fixture({ playing: false })
	assert.equal(f.scrolls.length, 0, 'Do not spend the initial scroll before native layout')
	f.measure()
	assert.equal(f.scrolls.at(-1).index, 0)
	assert(f.center() < 160)
	f.unmount()
})
await check('short/wide and tall viewport resizing keeps the preview visible, not width-percentage spaced', () => {
	const f = fixture()
	for (const [w, h] of [[390, 640], [750, 210], [320, 280]]) {
		f.measure(w, h)
		assert(f.center() > h * 0.25 && f.center() < h * 0.55, `Preview center ${f.center()} outside ${w}x${h}`)
	}
})
await check('leading timed blank rows do not hide the first readable intro line or highlight it early', () => {
	const lyrics = [{ index: 0, time: 0, lrc: '' }, { index: 1, time: 1, lrc: '  ' }, ...rows().map(row => ({ ...row, index: row.index + 2 }))]
	const f = fixture({ lyrics, current: lyrics[0] })
	f.measure()
	assert.equal(f.scrolls.at(-1).index, 2)
	assert(f.center(2) < 160)
	assert.equal(f.list.props.renderItem({ item: lyrics[2], index: 2 }).props.highlight, false)
})
await check('late lyrics and font/bilingual changes realign while paused without changing timestamp-based seek', async () => {
	const f = fixture({ lyrics: [], playing: false })
	f.lyrics = rows(); f.render(); f.measure(390, 320, [60, 72, 48])
	assert(f.center() < 160)
	f.mode = 'bilingual'; f.fontSize = 3; f.fontScale = 1.4
	f.measure(390, 320, [120, 96, 100])
	assert(f.center() < 170)
	const row = f.list.props.renderItem({ item: rows()[1], index: 1 })
	await row.props.onPress()
	assert.equal(f.seeks.at(-1), 26)
})
await check('opening lyrics mid-song and measuring wrapped rows uses the current row at the same upper-middle anchor', () => {
	const lyrics = rows(), f = fixture({ lyrics, current: lyrics[2], playing: false })
	f.measure(390, 320, [110, 80, 90])
	assert.equal(f.scrolls.at(-1).index, 2)
	assert(f.center(2) > 80 && f.center(2) < 170)
	assert.equal(f.list.props.renderItem({ item: lyrics[2], index: 2 }).props.highlight, true)
})
await check('native content-size updates do not steal a manual drag; ending the drag returns to playback', async () => {
	const f = fixture(); f.measure()
	f.list.props.onScrollBeginDrag()
	const before = f.scrolls.length
	f.list.props.onContentSizeChange?.(390, 1000)
	assert.equal(f.scrolls.length, before)
	await f.list.props.onMomentumScrollEnd(); f.render()
	f.list.props.onContentSizeChange?.(390, 1001)
	assert.equal(f.scrolls.at(-1).index, 0)
})

await check('ordinary timed following keeps the intro preview and never skips a later instrumental blank', () => {
	const lyrics = [...rows(), { index: 3, time: 40, lrc: '' }, { index: 4, time: 50, lrc: 'After the pause' }]
	const f = fixture({ lyrics }); f.measure()
	f.current = lyrics[0]; f.render()
	assert.equal(f.list.props.renderItem({ item: lyrics[0], index: 0 }).props.highlight, true)
	f.current = lyrics[3]; f.render()
	assert.equal(f.scrolls.at(-1).index, 3, 'Only leading blanks use the first-readable preview')
	assert.equal(f.scrolls.at(-1).animated, true, 'Normal timed following stays animated')
	const frame = f.list.props.getItemLayout(lyrics, 3)
	assert.equal(frame.offset, 320 * 0.38 + 3 * 48)
})

await check('playback and layout updates cannot grab the list between touch-down and the first drag scroll event', async () => {
	const lyrics = rows(), f = fixture({ lyrics }); f.measure()
	f.list.props.onScrollBeginDrag()
	const before = f.scrolls.length
	f.current = lyrics[2]; f.render()
	f.list.props.onContentSizeChange(390, 1000)
	assert.equal(f.scrolls.length, before)
	await f.list.props.onScrollEndDrag(); f.render()
	assert.equal(f.scrolls.at(-1).index, 2, 'A non-fling drag can also resume following')
})

await check('releasing a manual scroll while paused does not force the reader back to the playback line', async () => {
	const lyrics = rows(), f = fixture({ lyrics, current: lyrics[2], playing: false }); f.measure()
	f.list.props.onScrollBeginDrag()
	f.list.props.onScroll({ nativeEvent: { contentOffset: { y: 0 }, layoutMeasurement: { height: 320 } } })
	f.render()
	const before = f.scrolls.length
	await f.list.props.onScrollEndDrag(); f.render()
	assert.equal(f.scrolls.length, before)
})

await check('a failed native index retry targets the newest playback line, not a stale failed index', async () => {
	const lyrics = rows(), f = fixture({ lyrics }); f.measure()
	f.list.props.onScrollToIndexFailed({ index: 0 })
	f.current = lyrics[2]; f.render()
	await f.finishRetries()
	assert.equal(f.scrolls.at(-1).index, 2)
	assert.equal(f.scrolls.at(-1).animated, false)
})

await check('obsolete native retries cannot scroll a remounted list, an unmounted screen or an active drag', async () => {
	for (const boundary of ['remount', 'unmount', 'drag', 'finishedDrag']) {
		const f = fixture(); f.measure()
		f.list.props.onScrollToIndexFailed({ index: 0 })
		if (boundary === 'remount') { f.fontSize = 3; f.measure() }
		else if (boundary === 'unmount') f.unmount()
		else {
			f.list.props.onScrollBeginDrag()
			if (boundary === 'finishedDrag') { await f.list.props.onScrollEndDrag(); f.render() }
		}
		const before = f.scrolls.length
		await f.finishRetries()
		assert.equal(f.scrolls.length, before, boundary)
	}
})

finish()
