import { assert, checks, deferred, flush, loadModule } from './native-services-fixture.mjs'

const { check, finish } = checks()
function fixture() {
	const slots = [], effects = [], requests = [], saves = []
	let cursor = 0, mounted = true, dismissed = 0
	const react = {
		createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
		useMemo: callback => callback(),
		useRef: initial => slots[cursor++] ??= { current: initial },
		useState(initial) {
			const at = cursor++; slots[at] ??= { value: initial }
			return [slots[at].value, next => { assert(mounted, 'no state writes after unmount'); slots[at].value = typeof next === 'function' ? next(slots[at].value) : next }]
		},
		useEffect(callback, deps) {
			const at = cursor++, before = slots[at]
			if (!before || deps.some((value, i) => value !== before.deps[i])) {
				slots[at] = { deps, cleanup: before?.cleanup }
				effects.push(() => { slots[at].cleanup?.(); slots[at].cleanup = callback() })
			}
		},
	}
	const text = loadModule('src/locales/playlistFeature.ts', { '@/utils/i18n': { nowLanguage: { useValue: () => 'en' } } }).usePlaylistFeatureText()
	const component = loadModule('src/app/(modals)/importPlayList.tsx', {
		react, '@/constants/images': {}, '@/constants/tokens': { screenPadding: { horizontal: 16 } }, '@/helpers/logger': { logError() {} },
		'@/helpers/remotePlaylistStore': { importRemotePlaylist: (...args) => saves.push(args) }, '@/helpers/trackPlayerIndex': {},
		'@/helpers/userApi/remotePlaylist': {
			parseRemotePlaylistReference: () => ({ platform: 'Netease' }), findBoundPlaylist: () => undefined,
			fetchRemotePlaylistFromInput: (input, platform, options) => {
				const gate = deferred(); requests.push({ input, platform, options, gate }); return gate.promise
			},
		},
		'@/hooks/useAppTheme': { useThemeColors: () => ({}) }, '@/hooks/usePlaylistArtwork': { usePlaylistArtwork: () => ({}) },
		'@/locales/playlistFeature': { usePlaylistFeatureText: () => text }, '@/player/PlayerStore': { playListsStore: { useValue: () => [] } },
		'@/styles': { useDefaultStyles: () => ({}) }, '@expo/vector-icons': { Ionicons: 'Icon' }, 'expo-image-picker': {},
		'expo-router': { router: { dismiss: () => dismissed++ } }, 'expo-router/react-navigation': { useHeaderHeight: () => 20 },
		'react-native': { ...Object.fromEntries(['ActivityIndicator', 'Image', 'KeyboardAvoidingView', 'ScrollView', 'Text', 'TextInput', 'TouchableOpacity', 'View'].map(name => [name, name])),
			Platform: { OS: 'ios' }, StyleSheet: { create: value => value } },
		'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView', useSafeAreaInsets: () => ({ top: 20 }) },
	}, { Error })
	const all = node => !node || typeof node !== 'object' ? [] : [node, ...(node.props?.children ?? []).flat(Infinity).flatMap(all)]
	const flatten = node => !node || typeof node === 'boolean' ? '' : typeof node !== 'object' ? String(node) : (node.props?.children ?? []).flat(Infinity).map(flatten).join('')
	function render() { cursor = 0; const tree = component.default(); while (effects.length) effects.shift()(); return tree }
	const button = label => all(render()).find(node => node.type === 'TouchableOpacity' && flatten(node) === label)
	const input = value => all(render()).find(node => node.type === 'TextInput' && node.props.placeholder === text.linkPlaceholder).props.onChangeText(value)
	return { requests, saves, text, render, button, input, content: () => flatten(render()), get dismissed() { return dismissed },
		unmount() { for (const slot of slots) slot.cleanup?.(); mounted = false },
	}
}
const preview = extra => ({ id: 'remote:Netease:42', name: 'test preview', songs: [{ id: '1' }], remoteBinding: { platform: 'Netease', remoteId: '42' }, ...extra })

await check('preview displays bounded fetch progress, cancel aborts without saving, stale completion cannot replace a retry', async () => {
	const f = fixture(); f.input('first')
	const first = f.button(f.text.preview).props.onPress()
	assert(f.requests[0].options?.signal, 'UI must provide cancellation to the fetch helper')
	f.requests[0].options.onProgress({ loaded: 210, total: 2588 })
	assert.match(f.content(), /210\s*\/\s*2588/)
	f.button(f.text.cancelFetch).props.onPress()
	assert(f.requests[0].options.signal.aborted)
	assert.equal(f.dismissed, 0, 'Cancel fetch leaves the form open for retry')
	const second = f.button(f.text.preview).props.onPress()
	f.requests[1].gate.resolve(preview({ name: 'current' })); await second
	f.requests[0].options.onProgress({ loaded: 999, total: 999 })
	f.requests[0].gate.resolve(preview({ name: 'stale' })); await first
	assert(f.content().includes('current')); assert(!f.content().includes('stale'))
	assert.equal(f.saves.length, 0)
	f.button(f.text.confirm).props.onPress()
	assert.equal(f.saves[0][0].name, 'current')
	f.unmount()
})
await check('changing input/platform and unmount abort requests and ignore late progress/errors', async () => {
	for (const action of ['input', 'platform', 'unmount']) {
		const f = fixture(); f.input('first')
		const task = f.button(f.text.preview).props.onPress()
		if (action === 'input') f.input('second')
		else if (action === 'platform') f.button(f.text.Netease).props.onPress()
		else f.unmount()
		assert.equal(f.requests[0].options?.signal.aborted, true)
		f.requests[0].options.onProgress({ loaded: 5, total: 5 })
		f.requests[0].gate.reject(new Error('aborted')); await task; await flush()
		assert.equal(f.saves.length, 0)
		if (action !== 'unmount') f.unmount()
	}
})
await check('preview distinguishes missing details, failed network batches and genuinely empty lists', async () => {
	for (const value of [preview({ neteaseCompleteness: { unavailableSongIds: ['2'], failedSongIds: ['3', '4'] } }), preview({ songs: [] })]) {
		const f = fixture(); f.input('first')
		const task = f.button(f.text.preview).props.onPress()
		f.requests[0].gate.resolve(value); await task
		const content = f.content()
		if (value.songs.length) {
			assert(content.includes(f.text.unavailableSongs)); assert(content.includes(f.text.failedSongDetails))
		} else assert(content.includes(f.text.emptyPlaylist))
		assert.equal(f.saves.length, 0)
		f.unmount()
	}
})
finish()
