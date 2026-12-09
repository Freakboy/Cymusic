// Deterministic transport and hook contracts. --online additionally probes production endpoints.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import CryptoJS from 'crypto-js'
import axios from 'axios'

function load(path, imports) {
	const exports = {}
	vm.runInNewContext(
		ts.transpileModule(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'), {
			compilerOptions: {
				module: ts.ModuleKind.CommonJS,
				target: ts.ScriptTarget.ES2022,
				jsx: ts.JsxEmit.ReactJSX,
			},
		}).outputText,
		{
			exports,
			AbortController,
			Error,
			console,
			setTimeout: () => 0,
			clearTimeout() {},
			require(name) {
				assert.ok(name in imports, `Unexpected import ${name}`)
				return imports[name]
			},
		},
	)
	return exports
}
const txSearch = load('src/player/sourceResolver/txSearch.ts', { 'crypto-js': CryptoJS })
let calls = [],
	responses = []
const valid = (ids = ['a']) => ({
	data: {
		code: 0,
		req_1: {
			code: 0,
			data: {
				meta: { sum: ids.length },
				body: { song: { list: ids.map((mid) => ({ mid, title: mid, singer: [] })) } },
			},
		},
	},
})
const transport = {
	post: async (...args) => {
		calls.push(args)
		const response = responses.shift()
		if (response instanceof Error) throw response
		return typeof response === 'function' ? response(...args) : response
	},
}
const imports = {
	axios: transport,
	'crypto-js': CryptoJS,
	'@/player/sourceResolver/txSearch': txSearch,
}
const searchModule = load('src/helpers/searchAll.ts', imports)
const search = searchModule.default
responses = [valid()]
assert.equal((await search(' a ')).data[0].id, 'a')
assert.match(calls[0][0], /musics\.fcg\?sign=zzc/)
assert.equal(calls[0][1].comm.ct, '19')
assert.equal(calls[0][1].req_1.param.query, 'a')
assert.equal(calls[0][2].timeout, 8000)
for (const [type, key, number, item] of [
	['songs', 'song', 0, { mid: 'mid', title: 'Song', singer: [] }],
	['artists', 'singer', 1, { singerMID: 'artist', singerName: 'Artist' }],
	['albums', 'album', 2, { albumMID: 'album', albumName: 'Album' }],
	['playlists', 'songlist', 3, { dissid: 'playlist', dissname: 'Playlist' }],
]) {
	responses = [
		{
			data: {
				code: 0,
				req_1: { code: 0, data: { meta: { sum: 41 }, body: { [key]: { list: [item] } } } },
			},
		},
	]
	assert.equal((await search('query', 2, type)).hasMore, true)
	assert.equal(calls.at(-1)[1].req_1.param.search_type, number)
	assert.equal(calls.at(-1)[1].req_1.param.page_num, 2)
}
for (const first of [
	Object.assign(new Error('timeout'), { code: 'ECONNABORTED' }),
	Object.assign(new Error('unavailable'), { response: { status: 503 } }),
	{ data: { code: 2000 } },
]) {
	calls = []
	responses = [first, valid()]
	await search('a')
	assert.equal(calls.length, 2)
	assert.equal(calls[1][0], 'https://u.y.qq.com/cgi-bin/musicu.fcg')
	assert.equal(calls[0][1], calls[1][1], 'Fallback preserves query/category/page envelope')
}
for (const failure of [
	{ data: { code: 0, req_1: { code: 1000 } } },
	{ data: '<html>not JSON</html>' },
	{ data: { code: 0, req_1: { code: 0, data: {} } } },
	Object.assign(new Error('rate limited'), { response: { status: 429 } }),
	Object.assign(new Error('cancelled'), { code: 'ERR_CANCELED' }),
]) {
	calls = []
	responses = [failure, valid()]
	await assert.rejects(search('a'))
	assert.equal(calls.length, 1, 'No blind retry of business/schema/rate/cancel failures')
}
calls = []
responses = [valid([])]
assert.equal((await search('none')).data.length, 0)
assert.equal(calls.length, 1)
calls = []
responses = [
	Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }),
	Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }),
]
await assert.rejects(search('a'))
assert.equal(calls.length, 2, 'Fallback is bounded')
const controller = new AbortController()
calls = []
responses = [
	() => {
		controller.abort()
		throw Object.assign(new Error('network'), { code: 'ERR_NETWORK' })
	},
]
await assert.rejects(search('a', 1, 'songs', controller.signal), /CANCELLED/)
assert.equal(calls.length, 1, 'Abort stops fallback')
calls = []
await assert.rejects(search('a', 1, 'songs', controller.signal), /CANCELLED/)
assert.equal(calls.length, 0)
const late = new AbortController()
responses = [
	() => {
		late.abort()
		return valid()
	},
]
await assert.rejects(search('a', 1, 'songs', late.signal), /CANCELLED/)

let hotResponse, hotRequest
const hot = load('src/helpers/searchHot.ts', {
	axios: {
		get: async (...args) => {
			hotRequest = args
			return { data: hotResponse }
		},
	},
})
hotResponse = {
	code: 0,
	songlist: [
		{ data: { songmid: 'chart-mid', songname: 'Chart song', singer: [{ name: 'Artist' }] } },
	],
}
const songs = await hot.fetchSearchHot('songs')
assert.equal(songs[0].songmid, 'chart-mid')
assert.ok(hotRequest[0].includes('topid=26'))
assert.equal(songs[0].searchKind, undefined)
hotResponse = {
	code: 0,
	data: { list: [{ dissid: '123', dissname: 'Popular playlist', imgurl: 'http://image' }] },
}
const playlists = await hot.fetchSearchHot('playlists')
assert.ok(hotRequest[0].includes('sortId=5'))
assert.equal(playlists[0].searchKind, 'playlists')
assert.equal(playlists[0].artwork, 'https://image')
await hot.fetchSearchHot('playlists', undefined, 1)
assert.ok(hotRequest[0].includes('sin=10&ein=19'))
hotResponse = { code: 0, data: { list: [] } }
assert.equal((await hot.fetchSearchHot('playlists', undefined, 2)).length, 0)
await assert.rejects(hot.fetchSearchHot('playlists', undefined, -1), /Invalid hot page/)
for (const response of [
	{ code: 1 },
	{ code: 0, subcode: 1 },
	{ code: 0, data: { list: [] } },
	{ code: 0, data: { list: [{}] } },
]) {
	hotResponse = response
	await assert.rejects(hot.fetchSearchHot('playlists'))
}

// Catalogue payloads keep their real pagination units and navigable metadata IDs.
const catalogueBody = (kind, list, code = 0) => ({
	code: 0,
	[kind === 'artists' ? 'singerList' : 'new_album']: {
		code,
		data: { [kind === 'artists' ? 'singerlist' : 'albums']: list },
	},
})
hotResponse = catalogueBody('artists', [
	{ singer_mid: 'artist-mid', singer_name: 'Artist' },
	{ singer_mid: 'artist-mid', singer_name: 'Duplicate artist' },
])
const artists = await hot.fetchSearchHot('artists', undefined, 1)
assert.equal(artists.length, 1)
assert.equal(artists[0].id, 'artist-mid')
assert.equal(artists[0].singerMID, 'artist-mid')
assert.equal(artists[0].isArtist, true)
assert.equal(artists[0].searchKind, undefined)
assert.match(artists[0].artwork, /T001R500x500M000artist-mid\.jpg$/)
assert.equal(hotRequest[0], hot.HOT_CATALOGUE_URL)
assert.equal(hotRequest[1].timeout, 10000)
assert.equal(hotRequest[1].headers.referer, 'https://y.qq.com/')
assert.deepEqual(JSON.parse(hotRequest[1].params.data), {
	singerList: {
		module: 'Music.SingerListServer',
		method: 'get_singer_list',
		param: { area: -100, sex: -100, genre: -100, index: -100, sin: 80, cur_page: 2 },
	},
})
hotResponse = catalogueBody('albums', [
	{
		mid: 'album-mid',
		name: 'Album',
		singers: [{ name: 'One' }, { name: 'Two' }],
		photo: { pic_mid: 'album-mid_1' },
	},
])
const albums = await hot.fetchSearchHot('albums', undefined, 1)
assert.equal(albums[0].albumMID, 'album-mid')
assert.equal(albums[0].searchKind, 'albums')
assert.equal(albums[0].artist, 'One, Two')
assert.match(albums[0].artwork, /T002R500x500M000album-mid_1\.jpg$/)
assert.deepEqual(JSON.parse(hotRequest[1].params.data), {
	new_album: {
		module: 'newalbum.NewAlbumServer',
		method: 'get_new_album_info',
		param: { area: 1, start: 20, num: 20 },
	},
})
for (const kind of ['artists', 'albums']) {
	for (const response of [
		{ code: 1 },
		{ code: 0 },
		catalogueBody(kind, [], 1),
		catalogueBody(kind, []),
		catalogueBody(kind, [{}]),
		catalogueBody(kind, null),
	]) {
		hotResponse = response
		await assert.rejects(hot.fetchSearchHot(kind))
	}
	hotResponse = catalogueBody(kind, [])
	assert.equal((await hot.fetchSearchHot(kind, undefined, 2)).length, 0)
	const cancelled = new AbortController()
	cancelled.abort()
	const previousRequest = hotRequest
	await assert.rejects(hot.fetchSearchHot(kind, cancelled.signal), /HOT_CANCELLED/)
	await assert.rejects(hot.fetchSearchHot(kind, undefined, 100), /Invalid hot page/)
	assert.equal(
		hotRequest,
		previousRequest,
		'Cancelled and out-of-bounds pages never hit the network',
	)
}

// Actual hook: independent failures/retries, hide/unmount cancellation, stale completion.
const slots = [],
	effects = [],
	requests = []
let cursor = 0
const changed = (a, b) => !a || a.some((value, index) => value !== b[index])
const react = {
	useState(initial) {
		const i = cursor++
		if (!slots[i]) slots[i] = { value: initial }
		return [
			slots[i].value,
			(value) => {
				slots[i].value = typeof value === 'function' ? value(slots[i].value) : value
			},
		]
	},
	useRef(initial) {
		return (slots[cursor++] ||= { current: initial })
	},
	useCallback(fn) {
		return fn
	},
	useEffect(fn, deps) {
		const i = cursor++
		if (!slots[i] || changed(slots[i].deps, deps)) {
			const previous = slots[i]
			slots[i] = { deps }
			effects.push(() => {
				previous?.cleanup?.()
				slots[i].cleanup = fn()
			})
		}
	},
}
const hook = load('src/hooks/useSearchHot.ts', {
	react,
	'@/helpers/searchHot': {
		HOT_PAGE_SIZES: hot.HOT_PAGE_SIZES,
		fetchSearchHot: (kind, signal, page) =>
			new Promise((resolve, reject) => requests.push({ kind, signal, page, resolve, reject })),
	},
}).useSearchHot
let sections
function render(visible = true) {
	cursor = 0
	sections = [hook('songs', visible), hook('playlists', visible)]
	while (effects.length) effects.shift()()
}
async function flush() {
	for (let i = 0; i < 12; i++) await Promise.resolve()
}
render()
render()
assert.ok(sections.every((section) => section.loading))
requests[0].resolve(songs)
requests[1].reject(new Error('offline'))
await flush()
render()
assert.equal(sections[0].tracks[0].id, 'chart-mid')
assert.equal(sections[0].error, false)
assert.equal(sections[1].error, true)
sections[1].retry()
render()
assert.equal(requests.length, 3)
assert.equal(requests[2].kind, 'playlists')
render(false)
assert.equal(requests[2].signal.aborted, true)
requests[2].resolve([{ id: 'stale' }])
await flush()
render(false)
assert.equal(sections[1].tracks.length, 0)
render()
assert.equal(requests.length, 4)
requests[3].resolve(playlists)
await flush()
render()
assert.equal(sections[1].tracks[0].id, '123')
render(false)
render()
assert.equal(
	requests.length,
	4,
	'Successful sections survive query visibility without unnecessary reload',
)
sections[1].refresh()
render()
assert.equal(requests.at(-1).page, 0)
const firstPage = Array.from({ length: 10 }, (_, i) => ({ id: `list-${i}`, title: `List ${i}` }))
requests.at(-1).resolve(firstPage)
await flush()
render()
assert.equal(sections[1].tracks.length, 10)
sections[1].loadMore()
sections[1].loadMore()
render()
assert.equal(requests.at(-1).page, 1)
requests.at(-1).reject(new Error('offline'))
await flush()
render()
assert.equal(sections[1].tracks.length, 10, 'Failed append keeps existing lists')
sections[1].retry()
render()
assert.equal(requests.at(-1).page, 1, 'Retry uses the failed page')
requests.at(-1).resolve([
	{ id: 'list-9', title: 'Duplicate' },
	{ id: 'list-10', title: 'New' },
])
await flush()
render()
assert.equal(sections[1].tracks.length, 11)
assert.equal(sections[1].hasMore, false)
const requestCount = requests.length
sections[1].loadMore()
render()
assert.equal(requests.length, requestCount)
sections[1].refresh()
render()
const staleRefresh = requests.at(-1)
sections[1].refresh()
render()
assert.equal(staleRefresh.signal.aborted, true)
staleRefresh.resolve([{ id: 'stale-refresh' }])
requests.at(-1).resolve(firstPage)
await flush()
render()
assert.equal(sections[1].tracks.length, 10, 'Refresh replaces rather than appends')
assert.equal(sections[1].tracks[0].id, 'list-0')
console.log(
	'PASS: playlist refresh, append deduplication, failed-page retry, double-click guard, end and stale refresh',
)
sections[0].retry()
render()
for (const slot of slots) slot.cleanup?.()
assert.equal(requests.at(-1).signal.aborted, true)
console.log(
	'PASS: signed search categories/pages, classified bounded fallback, cancellation; real hot endpoint parsing and independent hook retry/stale states',
)

for (const kind of ['artists', 'albums']) {
	slots.length = 0
	effects.length = 0
	requests.length = 0
	let section
	const renderCatalogue = (visible = true) => {
		cursor = 0
		section = hook(kind, visible)
		while (effects.length) effects.shift()()
	}
	const firstPage = Array.from({ length: hot.HOT_PAGE_SIZES[kind] }, (_, i) => ({
		id: `${kind}-${i}`,
	}))
	renderCatalogue(false)
	assert.equal(requests.length, 0, 'Hidden categories do not fetch')
	renderCatalogue()
	requests.at(-1).resolve(firstPage)
	await flush()
	renderCatalogue()
	assert.equal(section.hasMore, true)
	section.loadMore()
	section.loadMore()
	renderCatalogue()
	assert.equal(requests.length, 2, 'Double clicks issue one page request')
	assert.equal(requests.at(-1).page, 1)
	requests.at(-1).reject(new Error('offline'))
	await flush()
	renderCatalogue()
	assert.equal(
		section.tracks.length,
		firstPage.length,
		'An append failure retains the current catalogue',
	)
	assert.equal(section.error, true)
	section.retry()
	renderCatalogue()
	assert.equal(requests.at(-1).page, 1)
	requests.at(-1).resolve([firstPage[0], { id: `${kind}-new` }])
	await flush()
	renderCatalogue()
	assert.equal(section.tracks.length, firstPage.length + 1, 'Appends deduplicate metadata IDs')
	assert.equal(section.hasMore, false, 'A short final page ends pagination')
	const count = requests.length
	section.loadMore()
	renderCatalogue()
	assert.equal(requests.length, count)
	section.refresh()
	renderCatalogue()
	assert.equal(requests.at(-1).page, 0)
	const stale = requests.at(-1)
	renderCatalogue(false)
	assert.equal(stale.signal.aborted, true)
	renderCatalogue()
	stale.resolve([{ id: 'stale' }])
	requests.at(-1).resolve([{ id: 'refreshed' }])
	await flush()
	renderCatalogue()
	assert.equal(section.tracks.length, 1)
	assert.equal(
		section.tracks[0].id,
		'refreshed',
		'Refresh replaces old content and ignores aborted responses',
	)
	for (const slot of slots) slot.cleanup?.()
	console.log(
		`PASS: ${kind} pagination, retained content on error, retry, refresh, request gating and cancellation`,
	)
}

// Actual search screen handlers: default snapshot queue, explicit append and hidden/stale rows.
slots.length = 0
effects.length = 0
react.useMemo = (factory) => factory()
const jsx = (type, props) => ({ type, props })
let inventory = [
	{ id: 'one', platform: 'tx', title: 'One' },
	{ id: 'two', platform: 'tx', title: 'Two' },
]
let savedMode = null,
	queueId = 'original',
	playbackFailure,
	blockedPlayback
const screenPlayback = [],
	screenAlerts = []
const hotEnable = new Map(),
	screenNavigation = []
const playlistInventory = [{ id: 'popular-list', title: 'Popular list', searchKind: 'playlists' }]
let artistInventory = [
	{ id: 'popular-artist', singerMID: 'artist-mid', title: 'Popular artist', isArtist: true },
]
const albumInventory = [
	{
		id: 'new-album',
		albumMID: 'album-mid',
		title: 'New album',
		artist: 'Album artist',
		searchKind: 'albums',
	},
]
const discoveryActions = []
const Screen = load('src/app/(tabs)/search/index.tsx', {
	react,
	'react/jsx-runtime': { jsx, jsxs: jsx },
	'@/components/SearchList': { SearchList: 'SearchList' },
	'@/components/TracksListItem': 'TracksListItem',
	'@/constants/tokens': {},
	'@/hooks/useAppTheme': { useThemeColors: () => ({}) },
	'@/helpers/searchAll': { default: async () => ({ data: [], hasMore: false }), __esModule: true },
	'@/locales/sourceSearch': {
		useSourceSearchText: () => ({
			playlists: 'Playlists',
			albums: 'Albums',
			prompt: 'Enter a query',
		}),
	},
	'@/locales/searchDiscovery': {
		useSearchDiscoveryText: () => ({
			songs: 'Hot songs',
			artists: 'Hot artists',
			albums: 'New albums',
			playlists: 'Hot playlists',
			more: { artists: 'More artists', albums: 'More albums', playlists: 'More playlists' },
			end: { artists: 'No more artists', albums: 'No more albums', playlists: 'No more playlists' },
			refresh: 'Refresh',
			failed: 'Failed',
		}),
	},
	'@/utils/i18n': { t: (key) => key },
	'@/hooks/useSearchHot': {
		useSearchHot: (kind, enabled) => {
			hotEnable.set(kind, enabled)
			return {
				tracks: {
					songs: inventory,
					artists: artistInventory,
					albums: albumInventory,
					playlists: playlistInventory,
				}[kind],
				loading: false,
				error: false,
				retry() {},
				hasMore: kind !== 'songs',
				refresh: () => discoveryActions.push([kind, 'refresh']),
				loadMore: () => discoveryActions.push([kind, 'more']),
			}
		},
	},
	'@/helpers/trackPlayerIndex': {
		async play(track) {
			screenPlayback.push(['append', track])
			if (playbackFailure) throw playbackFailure
		},
		async playWithReplacePlayList(track, queue) {
			screenPlayback.push(['replace', track, queue])
			if (playbackFailure) throw playbackFailure
			await blockedPlayback
		},
	},
	'@/store/PersistStatus': {
		get: (key) => {
			assert.equal(key, 'search.playbackMode')
			return savedMode
		},
	},
	'@/store/queue': {
		useQueue: () => ({
			setActiveQueueId: (id) => {
				queueId = id
			},
		}),
	},
	'expo-router': { router: { navigate: (route) => screenNavigation.push(route) } },
	'expo-image': { Image: 'Image' },
	'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
	'react-native': {
		Animated: { Value: class {}, View: 'Animated', spring: () => ({ start() {} }) },
		useWindowDimensions: () => ({ width: 400 }),
		StyleSheet: { create: (styles) => styles },
		Pressable: 'Pressable',
		Text: 'Text',
		TextInput: 'TextInput',
		View: 'View',
		ScrollView: 'ScrollView',
		TouchableOpacity: 'TouchableOpacity',
		ActivityIndicator: 'ActivityIndicator',
		Alert: { alert: (...args) => screenAlerts.push(args) },
	},
}).default
const nodes = (node) =>
	!node || typeof node !== 'object'
		? []
		: [node, ...[node.props?.children].flat(Infinity).flatMap(nodes)]
let screenTree
const renderScreen = () => {
	cursor = 0
	screenTree = Screen()
	while (effects.length) effects.shift()()
}
const rowHandler = () =>
	nodes(screenTree).find((node) => node.type === 'TracksListItem').props.onTrackSelect
renderScreen()
assert.equal(hotEnable.get('songs'), true)
assert.equal(hotEnable.get('playlists'), false)
assert.equal(hotEnable.get('artists'), false)
assert.equal(hotEnable.get('albums'), false)
assert.ok(
	!nodes(screenTree).some(
		(node) => node.type === 'Text' && node.props.children === 'Hot playlists',
	),
	'Songs category must not contain the hot playlist section',
)
assert.ok(
	!nodes(screenTree).some((node) => node.type === 'MenuView'),
	'Do not add an empty-query mode UI',
)
await rowHandler()(inventory[1])
assert.equal(screenPlayback.at(-1)[0], 'replace', 'Unset preference defaults hot songs to a list')
assert.equal(screenPlayback.at(-1)[1], inventory[1])
assert.deepEqual(
	Array.from(screenPlayback.at(-1)[2], (track) => track.id),
	['one', 'two'],
)
assert.notEqual(screenPlayback.at(-1)[2], inventory)
assert.notEqual(screenPlayback.at(-1)[2][0], inventory[0])
assert.ok(queueId.includes('search-hot') && queueId.includes('qq-chart-26'))
const oldQueueId = queueId,
	snapshot = screenPlayback.at(-1)[2],
	staleInventoryHandler = rowHandler()
const previousSong = inventory[0]
inventory = [{ id: 'new', platform: 'tx', title: 'New' }]
renderScreen()
const beforeStale = screenPlayback.length
await staleInventoryHandler(previousSong)
await rowHandler()(previousSong)
assert.equal(
	screenPlayback.length,
	beforeStale,
	'Old inventory callbacks and absent songs cannot play',
)
assert.deepEqual(
	Array.from(snapshot, (track) => track.id),
	['one', 'two'],
)
assert.equal(queueId, oldQueueId, 'Refreshing inventory cannot update a launched queue')
savedMode = 'append'
await rowHandler()(inventory[0])
assert.equal(
	screenPlayback.at(-1)[0],
	'append',
	'Explicit persisted append is respected without re-render',
)
assert.equal(queueId, oldQueueId)
savedMode = 'newplaylist'
await rowHandler()(inventory[0])
assert.equal(screenPlayback.at(-1)[0], 'replace')
assert.notEqual(queueId, oldQueueId)
const hiddenHandler = rowHandler(),
	inputHandler = nodes(screenTree).find((node) => node.type === 'TextInput').props.onChangeText
const beforeHidden = screenPlayback.length
inputHandler('query')
await hiddenHandler(inventory[0])
assert.equal(
	screenPlayback.length,
	beforeHidden,
	'Input intent blocks cached rows even before React renders',
)
renderScreen()
assert.ok(!nodes(screenTree).some((node) => node.type === 'TracksListItem'))
await hiddenHandler(inventory[0])
nodes(screenTree)
	.find((node) => node.type === 'TextInput')
	.props.onChangeText('')
renderScreen()
await hiddenHandler(inventory[0])
assert.equal(
	screenPlayback.length,
	beforeHidden,
	'An old hidden callback stays invalid after query is cleared',
)
await rowHandler()(inventory[0])
assert.equal(screenPlayback.length, beforeHidden + 1)
const beforeBatched = screenPlayback.length,
	batchedHandler = rowHandler()
const batchedInput = nodes(screenTree).find((node) => node.type === 'TextInput').props.onChangeText
batchedInput('temporary')
batchedInput('')
await batchedHandler(inventory[0])
assert.equal(
	screenPlayback.length,
	beforeBatched,
	'Batched query-away-and-back still invalidates cached hot rows',
)
renderScreen()
for (const mode of ['append', 'newplaylist']) {
	savedMode = mode
	playbackFailure = new Error(`${mode} failed`)
	await rowHandler()(inventory[0])
	assert.equal(screenAlerts.at(-1)[1], playbackFailure.message)
}
playbackFailure = undefined
savedMode = null
let unblock
blockedPlayback = new Promise((resolve) => {
	unblock = resolve
})
const firstPlay = rowHandler()(inventory[0])
const firstPendingId = queueId
blockedPlayback = undefined
await rowHandler()(inventory[0])
const latestId = queueId
assert.notEqual(latestId, firstPendingId)
unblock()
await firstPlay
assert.equal(
	queueId,
	latestId,
	'Earlier playback completion cannot overwrite the newest queue identity',
)
console.log(
	'PASS: actual hot song handler default snapshot/explicit append, independent queue IDs, hidden/stale guards and errors',
)

const selectCategory = (label) =>
	nodes(screenTree)
		.find(
			(node) =>
				node.type === 'Pressable' &&
				nodes(node).some((child) => child.type === 'Text' && child.props.children === label),
		)
		.props.onPress()
const oldSongHandler = rowHandler(),
	beforeCategoryPlay = screenPlayback.length
selectCategory('Playlists')
await oldSongHandler(inventory[0])
assert.equal(
	screenPlayback.length,
	beforeCategoryPlay,
	'Category intent blocks old song clicks before re-render',
)
renderScreen()
assert.equal(hotEnable.get('songs'), false)
assert.equal(hotEnable.get('playlists'), true)
assert.ok(!nodes(screenTree).some((node) => node.type === 'TracksListItem'))
assert.ok(
	!nodes(screenTree).some((node) => node.type === 'Text' && node.props.children === 'Hot songs'),
)
const playlistHandler = nodes(screenTree).find((node) => node.type === 'TouchableOpacity').props
	.onPress
playlistHandler()
assert.equal(screenNavigation.at(-1).params.id, 'popular-list')
const beforeCategoryNavigation = screenNavigation.length
selectCategory('find.artists')
playlistHandler()
assert.equal(
	screenNavigation.length,
	beforeCategoryNavigation,
	'Old playlist clicks are blocked during category change',
)
renderScreen()
assert.equal(hotEnable.get('songs'), false)
assert.equal(hotEnable.get('playlists'), false)
assert.equal(hotEnable.get('artists'), true)
assert.equal(hotEnable.get('albums'), false)
assert.ok(
	nodes(screenTree).some((node) => node.type === 'Text' && node.props.children === 'Hot artists'),
)
assert.ok(!nodes(screenTree).some((node) => node.type === 'TracksListItem'))
const staleArtistClick = nodes(screenTree).find((node) => node.type === 'TouchableOpacity').props
	.onPress
staleArtistClick()
assert.equal(screenNavigation.at(-1), '/(modals)/artist-mid')
selectCategory('More artists')
selectCategory('Refresh')
assert.deepEqual(discoveryActions.slice(-2), [
	['artists', 'more'],
	['artists', 'refresh'],
])
artistInventory = [{ id: 'replacement-artist', title: 'Replacement artist', isArtist: true }]
renderScreen()
const beforeStaleArtist = screenNavigation.length
staleArtistClick()
assert.equal(screenNavigation.length, beforeStaleArtist, 'Refresh invalidates old artist rows')
const artistClick = nodes(screenTree).find((node) => node.type === 'TouchableOpacity').props.onPress
selectCategory('Albums')
artistClick()
assert.equal(
	screenNavigation.length,
	beforeStaleArtist,
	'Category intent blocks artist navigation before render',
)
renderScreen()
assert.equal(hotEnable.get('artists'), false)
assert.equal(hotEnable.get('albums'), true)
assert.ok(
	nodes(screenTree).some((node) => node.type === 'Text' && node.props.children === 'New albums'),
)
assert.ok(
	nodes(screenTree).some((node) => node.type === 'Text' && node.props.children === 'Album artist'),
)
const albumClick = nodes(screenTree).find((node) => node.type === 'TouchableOpacity').props.onPress
albumClick()
assert.equal(screenNavigation.at(-1).params.kind, 'albums')
assert.equal(screenNavigation.at(-1).params.id, 'album-mid')
assert.equal(screenNavigation.at(-1).params.title, 'New album')
selectCategory('More albums')
selectCategory('Refresh')
assert.deepEqual(discoveryActions.slice(-2), [
	['albums', 'more'],
	['albums', 'refresh'],
])
const beforeAlbumInput = screenNavigation.length
nodes(screenTree)
	.find((node) => node.type === 'TextInput')
	.props.onChangeText('query')
albumClick()
assert.equal(
	screenNavigation.length,
	beforeAlbumInput,
	'Input intent blocks album rows before render',
)
renderScreen()
assert.ok(!nodes(screenTree).some((node) => node.type === 'TouchableOpacity'))
assert.ok(
	[...hotEnable.values()].every((enabled) => !enabled),
	'Keyword search suspends discovery requests',
)
nodes(screenTree)
	.find((node) => node.type === 'TextInput')
	.props.onChangeText('')
renderScreen()
albumClick()
assert.equal(
	screenNavigation.length,
	beforeAlbumInput,
	'Clearing the query cannot revive old album rows',
)
selectCategory('find.songs')
renderScreen()
await oldSongHandler(inventory[0])
assert.equal(
	screenPlayback.length,
	beforeCategoryPlay,
	'Category-away-and-back does not revive old song callbacks',
)
console.log(
	'PASS: four discovery categories, artist/album detail routes, controls, request gating and stale clicks',
)

if (process.argv.includes('--online')) {
	const online = load('src/helpers/searchAll.ts', { ...imports, axios }).default
	for (const type of ['songs', 'artists', 'albums', 'playlists']) {
		const result = await online('周杰伦', 1, type)
		assert.ok(result.data.length > 0)
		console.log(`ONLINE PASS: signed ${type}: ${result.data.length}`)
	}
	const secondPage = await online('周杰伦', 2, 'songs')
	assert.ok(secondPage.data.length > 0)
	console.log(`ONLINE PASS: signed songs page 2: ${secondPage.data.length}`)
	const remote = load('src/helpers/searchHot.ts', { axios })
	for (const kind of ['songs', 'artists', 'albums', 'playlists']) {
		const tracks = await remote.fetchSearchHot(kind)
		assert.ok(tracks.length > 0)
		console.log(`ONLINE PASS: hot ${kind}: ${tracks.length}, first=${tracks[0].title}`)
		if (kind === 'artists' || kind === 'albums') {
			const next = await remote.fetchSearchHot(kind, undefined, 1)
			assert.ok(next.length > 0)
			assert.ok(
				!next.some((track) => tracks.some((previous) => previous.id === track.id)),
				'Next page must advance',
			)
			console.log(`ONLINE PASS: hot ${kind} page 2: ${next.length}, first=${next[0].title}`)
		}
	}
}
