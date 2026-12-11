// Production screen -> playlist -> list -> row, with a bounded virtualizer/native seam.
// This checks the scroll contract, not native FlashList layout or device frame rate.
import { assert, loadModule, flush } from './native-services-fixture.mjs'
import { createFixture } from './file-system-fixture.mjs'

const songs = Array.from({ length: 2400 }, (_, index) => ({
	id: String(Math.floor(index / 2)),
	platform: index % 2 ? 'tx' : 'wy',
	title: `Song ${index}`,
	artist: index === 2398 ? '李健' : 'Artist',
	album: index === 2398 ? '冬日现场' : undefined,
	url: 'Unknown',
	...(index === 2399 ? { unavailable: true } : {}),
}))
const playlist = { id: 'remote', title: 'Large playlist', songs, coverImg: 'https://example.com/cover' }
const calls = { cache: [], replace: [], deletes: [], refresh: [], navigate: [], selected: [], scroll: [] }
let currentMusic, activeQueueId, playing = false, windowStart = 0, rowRenders = 0
let routeId = playlist.id, playlists = [playlist], language = 'zh', screenRendering = false, stateCursor = 0
const screenState = []
const effects = []
const react = {
	memo: (component) => component,
	useMemo: (compute) => compute(),
	useCallback: (callback) => callback,
	useRef: (value) => ({ current: value }),
	useState: (value) => {
		if (!screenRendering) return [typeof value === 'function' ? value() : value, () => {}]
		const index = stateCursor++
		if (!(index in screenState)) screenState[index] = typeof value === 'function' ? value() : value
		return [screenState[index], (next) => {
			screenState[index] = typeof next === 'function' ? next(screenState[index]) : next
		}]
	},
	useEffect: (effect) => effects.push(effect),
	createElement: (type, props, ...children) => ({ type, props: { ...props, children: children.flat() } }),
}
const native = Object.fromEntries([
	'View', 'ScrollView', 'Text', 'TextInput', 'Pressable', 'TouchableOpacity', 'TouchableHighlight', 'ActivityIndicator',
].map((name) => [name, name]))
native.StyleSheet = { create: (value) => value }
native.Alert = { alert() {} }
const facade = {
	useCurrentMusic: () => currentMusic,
	isCurrentTrackRetryable: () => false,
	isCached: async (track) => { calls.cache.push(track); return false },
	playWithReplacePlayList: async (...args) => calls.replace.push(args),
	deleteSongFromStoredPlayList: (...args) => calls.deletes.push(args),
	setRepeatMode() {},
}
const playerModule = {
	__esModule: true, default: facade,
	playListsStore: { useValue: () => playlists },
	isCachedIconVisibleStore: { useValue: () => true },
	MusicRepeatMode: { QUEUE: 'queue', SHUFFLE: 'shuffle' },
	repeatModeStore: { setValue() {} },
}
const router = { navigate: (...args) => calls.navigate.push(args), replace() {} }
const styles = { container: { flex: 1 }, text: {}, itemSeparator: {} }
const common = {
	react,
	'react-native': native,
	'expo-image': { Image: 'Image' },
	'expo-router': { router, Redirect: 'Redirect', useLocalSearchParams: () => ({ name: routeId }) },
	'@/constants/images': { unknownTrackImageUri: 'unknown' },
	'@/constants/tokens': { fontSize: { lg: 24 }, screenPadding: { horizontal: 16 } },
	'@/helpers/trackPlayerIndex': playerModule,
	'@/styles': { useDefaultStyles: () => styles, useUtilsStyles: () => styles },
	'@/hooks/useAppTheme': { useThemeColors: () => ({}) },
}
const load = (path, mocks = {}) => loadModule(path, { ...common, ...mocks }, { React: react })
const media = load('src/utils/mediaItem.ts', {
	'@/constants/commonConst': {}, '@/store/mediaExtra': {},
})
const Row = load('src/components/TracksListItem.tsx', {
	'@/hooks/useTrackArtwork': { useTrackArtwork: (track) => ({ source: { uri: track.artwork || 'unknown' }, onError() {}, onLoad() {} }) },
	'@/components/TrackShortcutsMenu': { TrackShortcutsMenu: 'TrackShortcutsMenu' },
	'@/utils/imageUtils': { getThumbnailArtwork: (value) => value },
	'@/utils/rpx': (value) => value,
	'@expo/vector-icons': { Entypo: 'Icon', Ionicons: 'Icon' },
	'react-native-loader-kit': 'Loader',
	'./utils/StopPropagation': { StopPropagation: 'StopPropagation' },
}).default
const { QueueControls } = load('src/components/QueueControls.tsx', {
	'@/utils/i18n': { t: (key) => key },
	'@expo/vector-icons': { Ionicons: 'Icon' },
	'lodash.shuffle': (tracks) => [...tracks].reverse(),
	'react-native-gesture-handler': { TouchableOpacity: 'TouchableOpacity' },
})
const { TracksList } = load('src/components/TracksList.tsx', {
	'@/components/TracksListItem': { __esModule: true, default: (props) => { rowRenders++; return Row(props) } },
	'@/utils/mediaItem': media,
	'@/store/queue': { useQueue: () => ({ activeQueueId, setActiveQueueId: (id) => { activeQueueId = id } }) },
	'@rntp/player': { useIsPlaying: () => playing },
	'@shopify/flash-list': { FlashList: 'FlashList' },
	'./QueueControls': { QueueControls },
})
const { PlaylistTracksList } = load('src/components/PlaylistTracksList.tsx', {
	'@/hooks/usePlaylistArtwork': { usePlaylistArtwork: () => ({ source: { uri: playlist.coverImg }, onError() {} }) },
	'@/helpers/miscellaneous': { generateTracksListId: (title) => title },
	'./TracksList': { TracksList }, './QueueControls': { QueueControls },
})
const filters = load('src/helpers/filter.ts')
const labels = load('src/locales/playlistFeature.ts', { '@/utils/i18n': { nowLanguage: { useValue: () => language } } })
const ProductionScreen = load('src/app/(tabs)/favorites/[name].tsx', {
	'@/components/PlaylistTracksList': { PlaylistTracksList },
	'@/helpers/filter': filters,
	'@/locales/playlistFeature': labels,
	'@/helpers/remotePlaylistStore': { refreshRemotePlaylist: async (id) => { calls.refresh.push(id); return playlist } },
	'@/helpers/userApi/remotePlaylist': { getPlaylistReference: () => ({ provider: 'wy' }), remotePlaylistId: () => playlist.id },
}).default
const Screen = () => {
	screenRendering = true; stateCursor = 0
	try { return ProductionScreen() } finally { screenRendering = false }
}

// Interpret actual JSX recursively. Only FlashList chooses a viewport window; eager
// data.map rows in any production component still execute and break the row bound.
function render(node, ancestors = []) {
	if (Array.isArray(node)) return node.map((child) => render(child, ancestors))
	if (!node || typeof node !== 'object') return node
	if (typeof node.type === 'function') return render(node.type(node.props), ancestors)
	if (node.type === 'FlashList') {
		assert(!ancestors.includes('ScrollView'), 'FlashList must not have a parent ScrollView')
		assert.equal(node.props.scrollEnabled, true, 'Detail FlashList must own scrolling')
		const children = [node.props.ListHeaderComponent]
		if (!node.props.data.length) children.push(node.props.ListEmptyComponent)
		node.props.ref.current = { scrollToOffset: (options) => calls.scroll.push(options) }
		for (let index = windowStart; index < Math.min(windowStart + 12, node.props.data.length); index++) {
			children.push(node.props.renderItem({ item: node.props.data[index], index, target: 'Cell' }))
		}
		return { ...node, props: { ...node.props, children: render(children, [...ancestors, node.type]) } }
	}
	return { ...node, props: { ...node.props, children: render(node.props.children, [...ancestors, node.type]) } }
}
const nodes = (node) => Array.isArray(node) ? node.flatMap(nodes) : !node || typeof node !== 'object'
	? [] : [node, ...nodes(node.props?.children)]
const find = (tree, type) => nodes(tree).find((node) => node.type === type)
const all = (tree, type) => nodes(tree).filter((node) => node.type === type)
const run = async (element = react.createElement(Screen)) => {
	rowRenders = 0
	calls.cache.length = 0
	const tree = render(element)
	const cleanups = effects.splice(0).map((effect) => effect())
	await flush()
	assert(rowRenders <= 12, `Only viewport rows may render, got ${rowRenders}`)
	assert.equal(calls.cache.length, rowRenders, 'Only visible rows execute their real cache effects')
	cleanups.forEach((cleanup) => cleanup?.())
	return tree
}

let tree = await run()
let list = find(tree, 'FlashList')
assert.equal(all(tree, 'FlashList').length, 1)
assert.equal(list.props.data, songs, 'Full queue remains data, not mounted rows')
assert.equal(list.props.contentInsetAdjustmentBehavior, 'automatic')
assert.equal(Object.assign({}, ...[list.props.style].flat()).flex, 1)
assert.equal(list.props.contentContainerStyle.paddingBottom, 128)
assert.equal(find(tree, 'Image').props.source.uri, playlist.coverImg)
assert.equal(find(tree, 'Image').props.style.height, '100%')
assert.equal(all(tree, 'TouchableOpacity').length, 3, 'Refresh, play and shuffle remain in header')
await find(tree, 'TouchableOpacity').props.onPress()
assert.deepEqual(calls.refresh, [playlist.id])
const keys = songs.map(list.props.keyExtractor)
assert.equal(new Set(keys).size, songs.length, 'Keys include platform even for unavailable tracks')
assert.notEqual(list.props.keyExtractor({ id: 'same' }), list.props.keyExtractor({ id: 'same', platform: 'wy' }))

// Jump directly to the final viewport, then press a real row. No preceding rows render.
windowStart = 2388
tree = await run()
const pressed = songs[2398]
await all(tree, 'TouchableHighlight')[10].props.onPress()
assert.equal(calls.replace.length, 1)
assert.equal(calls.replace[0][0], pressed)
assert.equal(calls.replace[0][1], songs)
assert.equal(activeQueueId, playlist.title)
assert.equal(rowRenders, 12)
const menu = all(tree, 'TrackShortcutsMenu')[10]
menu.props.onDeleteTrack(pressed.id)
assert.equal(calls.deletes[0][0], playlist)
assert.equal(calls.deletes[0][1], pressed, 'Deletion retains platform for colliding IDs')

// Same active queue, other platform with the same ID must still select the song.
currentMusic = songs[2399]
playing = true
tree = await run()
await all(tree, 'TouchableHighlight')[10].props.onPress()
assert.equal(calls.replace.length, 2)
assert.equal(calls.replace[1][0], pressed)
await all(tree, 'TouchableHighlight')[11].props.onPress()
assert.deepEqual(calls.navigate, [['/player']])
assert.equal(calls.replace.length, 2)

tree = await run(react.createElement(PlaylistTracksList, {
	playlist, tracks: songs, scrollEnabled: true, isMultiSelectMode: true,
	selectedTracks: new Set([pressed.id]),
	onToggleSelection: (id) => calls.selected.push(id),
}))
all(tree, 'TouchableHighlight')[10].props.onPress()
assert.deepEqual(calls.selected, [pressed.id])
assert.equal(calls.replace.length, 2, 'Multi-selection must not replace queue')

// Other callers, including localMusic, retain the old non-scrolling default.
const legacy = PlaylistTracksList({ playlist, tracks: songs })
assert.equal(TracksList(legacy.props).props.scrollEnabled, false)

// Search drives the real detail input, filter, virtualized rows and playback/deletion callbacks.
currentMusic = undefined; playing = false; windowStart = 0
tree = await run()
assert.equal(find(tree, 'TextInput').props.placeholder, labels.usePlaylistFeatureText().searchSongs)
assert.equal(find(tree, 'FlashList').props.keyboardShouldPersistTaps, 'handled')
assert.equal(find(tree, 'FlashList').props.keyboardDismissMode, 'on-drag')
assert.equal(filters.filterPlaylistTracks(songs, '  \t'), songs, 'An empty query retains the complete inventory')
assert.deepEqual(Array.from(filters.filterPlaylistTracks(songs, 'ＳＯＮＧ　2398')), [pressed])
assert.deepEqual(Array.from(filters.filterPlaylistTracks([{ id: 'missing' }], 'missing')), [], 'Missing metadata is safe')
const textIncludes = (value) => all(tree, 'Text').some(node => node.props.children.includes(value))
const changeSearch = async (query) => {
	find(tree, 'TextInput').props.onChangeText(query)
	tree = await run()
	assert.equal(calls.scroll.at(-1).offset, 0, 'Changing the query asks the native list to show the first matches')
	return find(tree, 'FlashList')
}
const beforeSearch = calls.replace.length
list = await changeSearch('sOnG 2398')
assert.deepEqual(Array.from(list.props.data), [pressed], 'Title search reaches a song at the end of a large playlist')
assert(textIncludes('找到 1 / 2400 首歌曲'))
assert.equal(rowRenders, 1)
assert.equal(all(tree, 'TouchableOpacity').length, 1, 'Search keeps refresh available and collapses the large cover/play controls')
assert.equal(calls.replace.length, beforeSearch, 'Typing never changes playback')
await all(tree, 'TouchableHighlight')[0].props.onPress()
assert.equal(calls.replace.at(-1)[0], pressed)
assert.equal(calls.replace.at(-1)[1], songs, 'Selecting a match keeps the complete playlist and its original order')
all(tree, 'TrackShortcutsMenu')[0].props.onDeleteTrack(pressed.id)
assert.equal(calls.deletes.at(-1)[0], playlist)
assert.equal(calls.deletes.at(-1)[1], pressed, 'Filtered deletion retains the song platform and original playlist')
list = await changeSearch('李健 冬日')
assert.deepEqual(Array.from(list.props.data), [pressed], 'Artist and album terms can be combined')
list = await changeSearch('no such song')
assert.equal(list.props.data.length, 0)
assert(textIncludes(labels.usePlaylistFeatureText().noSearchResults))
assert(textIncludes('找到 0 / 2400 首歌曲'))
assert.equal(rowRenders, 0)
find(tree, 'Pressable').props.onPress()
tree = await run()
assert.equal(find(tree, 'TextInput').props.value, '')
assert.equal(find(tree, 'FlashList').props.data, songs)
assert.equal(all(tree, 'TouchableOpacity').length, 3, 'Clear restores the cover, playback controls and full list')

await changeSearch('Song 2398')
await find(tree, 'TouchableOpacity').props.onPress()
const added = { id: 'new-song', platform: 'wy', title: 'Song 2398 live', artist: '李健' }
const refreshedSongs = [...songs, added]
playlists = [{ ...playlist, songs: refreshedSongs }]
tree = await run()
list = find(tree, 'FlashList')
assert.equal(list.props.data.length, 2, 'A changed playlist inventory is filtered again with the current query')
assert(textIncludes('找到 2 / 2401 首歌曲'))
await all(tree, 'TouchableHighlight')[1].props.onPress()
assert.equal(calls.replace.at(-1)[0], added)
assert.equal(calls.replace.at(-1)[1], refreshedSongs)

const other = { id: 'other', title: 'Other playlist', songs: [songs[1]] }
playlists = [playlist, other]; routeId = other.id
tree = await run()
assert.equal(find(tree, 'TextInput').props.value, '', 'A different playlist starts without the previous query')
assert.equal(find(tree, 'FlashList').props.data, other.songs)
routeId = playlist.id
tree = await run()
assert.equal(find(tree, 'TextInput').props.value, '', 'Returning after changing playlists does not revive the old query')
assert.equal(find(tree, 'FlashList').props.data, songs)
language = 'en'
await changeSearch('no such song')
assert.equal(find(tree, 'TextInput').props.placeholder, labels.usePlaylistFeatureText().searchSongs)
assert(textIncludes('0 of 2400 songs'))
assert(textIncludes('No matching songs in this playlist'))
assert.equal(songs.length, 2400, 'Search never edits the saved playlist inventory')

// Exercise the real playback facade as well as the UI call boundary. Native audio
// and source resolution are controlled, but business queue/indexing are production.
const renderedBeforePlayback = rowRenders
const fixture = createFixture()
try {
	const sourceCalls = []
	const queueOwner = {}
	const h = fixture.runtime({ moduleOverrides: {
		react,
		'@/store/playList': queueOwner,
		'@/player/MusicSourceResolver': {
			resolveSource: async (track) => {
				sourceCalls.push(track)
				return { url: `https://example.com/${track.platform}/${track.id}.mp3`, wasCached: false }
			},
			prepareNextTrack: async () => null,
			cancelPreparedNextTrack() {},
			isPreparedNextTrackValid: () => false,
			setCurrentStreamPriority() {},
			withSourceRuntimeLock: (action) => action(),
		},
		'@/helpers/carPlay': { startCarPlayBridge: async () => {} },
	} })
	Object.assign(queueOwner, h.load('src/store/playList.ts'))
	const player = h.load('src/helpers/trackPlayerIndex.ts').default
	const selected = songs[1800]
	await player.playWithReplacePlayList(selected, songs)
	assert.equal(player.getPlayList().length, 2400)
	assert.deepEqual(Array.from(player.getPlayList(), (track) => [track.platform, track.id]),
		songs.map((track) => [track.platform, track.id]), 'Business queue preserves imported order and unavailable rows')
	assert.equal(player.getCurrentMusic().id, selected.id)
	assert.equal(player.getCurrentMusic().platform, selected.platform)
	assert.equal(sourceCalls.length, 1, 'Selecting a large queue resolves only the selected song')
	assert.equal(h.player.queue.length, 2, 'Native queue holds current audio and a placeholder')
	await player.skipToNext()
	assert.equal(player.getCurrentMusic().id, songs[1801].id)
	assert.equal(player.getCurrentMusic().platform, songs[1801].platform)
	await player.skipToPrevious()
	assert.equal(player.getCurrentMusic().id, selected.id)
	assert.equal(player.getCurrentMusic().platform, selected.platform)
	assert.equal(rowRenders, renderedBeforePlayback, 'Business queue selection does not render queue rows')
} finally {
	await fixture.dispose()
}
console.log('PASS: detail search covers title/artist/album, clear/empty/count/locales, inventory and route changes, scroll commands, full queue selection and platform-safe deletion; one scrolling FlashList retains bounded rows/cache work and legacy defaults')
