// Run: node scripts/check-track-navigation.mjs
// Production controls, queue, resolver and lx adapter; native delivery and source timing are controlled.
import { createFixture, item } from './file-system-fixture.mjs'
import { assert, checks, deferred, flush, loadModule } from './native-services-fixture.mjs'
import { assertRetired, createSourceFixture } from './source-runtime-fixture.mjs'

const fixture = createFixture(), suite = checks()
const song = id => item(String(id).padStart(14, '0'), undefined, { platform: 'tx' })
function runtime(options = {}) {
	let persistence
	class State {
		constructor(value) { this.value = value }
		getValue = () => this.value
		setValue = value => { this.value = value }
		useValue = this.getValue
	}
	const queue = loadModule('src/store/playList.ts', {
		'@/utils/stateMapper': { GlobalState: State },
		'@/store/PersistStatus': { set: (...args) => persistence.set(...args) },
	})
	const h = fixture.runtime({ moduleOverrides: { '@/store/playList': queue, ...options.moduleOverrides } })
	persistence = h.persistence
	Object.assign(h.player, h.load('node_modules/@rntp/player/src/events/index.ts'))
	const source = { id: 'test', name: 'test', getMusicUrl: async () => 'https://audio.test/default.mp3' }
	const configure = () => {
		h.stores.musicApiSelectedStore.setValue(source)
		h.stores.musicApiStore.setValue([source])
		h.stores.autoCacheLocalStore.setValue(false)
	}
	configure()
	const facade = h.load('src/helpers/trackPlayerIndex.ts').default
	return { ...h, source, facade, async setup() { await facade.setupTrackPlayer(); configure() } }
}
async function settle() {
	for (let index = 0; index < 5; index++) { await flush(); await new Promise(setImmediate) }
}

await suite.check('one Next immediately selects the adjacent song while its source is pending', async () => {
	const h = runtime(), songs = [song(1), song(2), song(3)], pending = deferred()
	h.facade.addAll(songs); await h.facade.play({ ...songs[0], url: 'https://audio.test/first.mp3' })
	h.source.getMusicUrl = () => pending.promise
	const task = h.facade.skipToNext()
	try {
		await settle()
		assert.equal(h.facade.getCurrentMusic().id, songs[1].id)
		assert.notEqual(h.stores.trackSourceLoadingStore.getValue(), null)
	} finally { pending.resolve('https://audio.test/second.mp3'); await task }
})

for (const direction of ['next', 'previous']) for (const outcome of ['success', 'failure']) {
	await suite.check(`a ${direction} click supersedes a slow Next and ignores its late ${outcome}`, async () => {
		const h = runtime(), songs = [song(1), song(2), song(3)], pending = deferred(), requests = []
		h.facade.addAll(songs); await h.facade.play({ ...songs[0], url: 'https://audio.test/first.mp3' })
		h.source.getMusicUrl = async (_title, _artist, mid) => {
			requests.push(mid)
			return mid === songs[1].id ? pending.promise : `https://audio.test/${mid}.mp3`
		}
		const oldSkip = h.facade.skipToNext(); await settle()
		const latest = direction === 'next' ? songs[2] : songs[0]
		const newSkip = h.facade[direction === 'next' ? 'skipToNext' : 'skipToPrevious']()
		try {
			await settle()
			assert.equal(h.facade.getCurrentMusic().id, latest.id, 'A slow source must not swallow the new click')
			assert.equal(h.player.getActiveMediaItem()?.extras.cymusic.id, latest.id)
			assert.equal(h.stores.trackSkipLoadingStore.getValue(), null)
			const commands = h.calls.player.length
			if (outcome === 'success') pending.resolve('https://audio.test/late-second.mp3')
			else pending.reject(new Error('Network request failed'))
			await oldSkip; await newSkip; await settle()
			assert.equal(h.facade.getCurrentMusic().id, latest.id, 'The old source must not jump back later')
			assert.equal(h.calls.player.length, commands)
			assert.deepEqual(requests, [songs[1].id, latest.id])
		} finally { pending.resolve('https://audio.test/late-second.mp3'); await oldSkip; await newSkip }
	})
}

await suite.check('an older skip finishing cannot clear the latest skip spinner or source token', async () => {
	const h = runtime(), songs = [song(1), song(2), song(3)], oldSource = deferred(), newSource = deferred()
	h.facade.addAll(songs); await h.facade.play({ ...songs[0], url: 'https://audio.test/first.mp3' })
	h.source.getMusicUrl = (_title, _artist, mid) => mid === songs[1].id ? oldSource.promise : newSource.promise
	const oldSkip = h.facade.skipToNext(); await settle()
	const newSkip = h.facade.skipToNext(), token = h.stores.trackSourceLoadingStore.getValue()
	try {
		await settle()
		await oldSkip
		assert.equal(h.facade.getCurrentMusic().id, songs[2].id)
		assert.equal(h.stores.trackSourceLoadingStore.getValue(), token)
		assert.equal(h.stores.trackSkipLoadingStore.getValue(), 'next')
	} finally {
		oldSource.resolve('https://audio.test/old.mp3'); newSource.resolve('https://audio.test/new.mp3')
		await oldSkip; await newSkip
	}
	assert.equal(h.stores.trackSkipLoadingStore.getValue(), null)
	assert.equal(h.player.getActiveMediaItem().extras.cymusic.id, songs[2].id)
})

await suite.check('a burst of Next clicks installs only the final selection and never replays intermediate targets', async () => {
	const h = runtime(), songs = Array.from({ length: 120 }, (_, index) => song(index)), requests = []
	h.facade.addAll(songs); await h.facade.play({ ...songs[0], url: 'https://audio.test/first.mp3' })
	h.source.getMusicUrl = async (_title, _artist, mid) => { requests.push(mid); return `https://audio.test/${mid}.mp3` }
	const commands = h.calls.player.filter(([op]) => op === 'items').length
	const tasks = Array.from({ length: 100 }, () => h.facade.skipToNext())
	assert.equal(h.facade.getCurrentMusic().id, songs[100].id)
	await Promise.all(tasks)
	assert.deepEqual(requests, [songs[100].id])
	assert.equal(h.calls.player.filter(([op]) => op === 'items').length, commands + 1)
	assert.equal(h.player.getActiveMediaItem().extras.cymusic.id, songs[100].id)
	assert.equal(h.stores.trackSkipLoadingStore.getValue(), null)
})

await suite.check('manual Next cancels an old delayed recovery instead of jumping again after the retry delay', async () => {
	const gate = deferred(), h = runtime({ moduleOverrides: { '@/utils/delay': () => gate.promise } })
	const songs = [song(1), song(2), song(3)], requests = []
	h.facade.addAll(songs); await h.facade.play({ ...songs[0], url: 'https://audio.test/first.mp3' })
	h.source.getMusicUrl = async (_title, _artist, mid) => {
		requests.push(mid)
		if (mid === songs[1].id) throw new Error('Network request failed')
		return 'https://audio.test/third.mp3'
	}
	const oldSkip = h.facade.skipToNext(); await settle()
	assert.equal(h.stores.playbackRecoveryStore.getValue(), 'retrying')
	try {
		await h.facade.skipToNext()
		const commands = h.calls.player.length
		gate.resolve(); await oldSkip; await settle()
		assert.equal(h.facade.getCurrentMusic().id, songs[2].id)
		assert.deepEqual(requests, [songs[1].id, songs[2].id])
		assert.equal(h.calls.player.length, commands)
		assert.equal(h.stores.playbackRecoveryStore.getValue(), null)
	} finally { gate.resolve(); await oldSkip }
})

await suite.check('old native errors and duplicate placeholder events cannot advance a newly selected track', async () => {
	const h = runtime(); await h.setup()
	const songs = [song(1), song(2), song(3), song(4)], pending = deferred()
	h.facade.addAll(songs); await h.facade.play({ ...songs[0], url: 'https://audio.test/first.mp3' })
	const stalePlaceholder = h.player.queue[1]
	h.source.getMusicUrl = (_title, _artist, mid) => mid === songs[1].id ? pending.promise : 'https://audio.test/third.mp3'
	const oldSkip = h.facade.skipToNext(); await settle()
	h.player.state = 'error'
	h.player.emit(h.player.Event.PlaybackError, { code: 'network' })
	await h.facade.skipToNext()
	const commands = h.calls.player.length
	for (let index = 0; index < 3; index++) h.player.emit(h.player.Event.MediaItemTransition, { index: 1, item: stalePlaceholder })
	pending.resolve('https://audio.test/late.mp3'); await oldSkip; await settle()
	assert.equal(h.facade.getCurrentMusic().id, songs[2].id)
	assert.equal(h.calls.player.length, commands)
})

await suite.check('list loop wraps one song per click, including clicks made before resolution completes', async () => {
	const h = runtime(), songs = [song(1), song(2), song(3)]
	h.facade.addAll(songs); await h.facade.play({ ...songs[2], url: 'https://audio.test/third.mp3' })
	const next = h.facade.skipToNext()
	assert.equal(h.facade.getCurrentMusic().id, songs[0].id)
	const previous = h.facade.skipToPrevious()
	assert.equal(h.facade.getCurrentMusic().id, songs[2].id)
	await Promise.all([next, previous])
	assert.equal(h.player.getActiveMediaItem().extras.cymusic.id, songs[2].id)
	assert.equal(h.facade.getPlayList().length, 3)
})

await suite.check('reset cancels a stuck source and allows another track to resolve immediately', async () => {
	const h = runtime(), first = song(1), next = song(2), pending = deferred()
	h.source.getMusicUrl = (_title, _artist, mid) => mid === first.id ? pending.promise : 'https://audio.test/second.mp3'
	const oldPlay = h.facade.play(first); await settle()
	h.facade.reset()
	const newPlay = h.facade.play(next)
	try {
		await settle()
		assert.equal(h.player.getActiveMediaItem()?.extras.cymusic.id, next.id)
	} finally { pending.resolve('https://audio.test/late.mp3'); await oldPlay; await newPlay }
})

await suite.check('Next cancels a real lx adapter request and its HTTP child before resolving the latest song', async () => {
	const http = deferred(), network = [], sourceHost = createSourceFixture({ fetch: (_url, options) => {
		network.push(options); return http.promise
	} })
	const api = await sourceHost.initialized('navigation'), songs = [song(1), song(2), song(3)]
	const native = sourceHost.native, load = native.loadScript.bind(native), send = native.sendAction.bind(native)
	native.loadScript = info => {
		const generation = load(info)
		queueMicrotask(() => native.init(generation, { info: { sources: api.sources } }))
		return generation
	}
	native.sendAction = (action, data, generation) => {
		send(action, data, generation)
		const request = JSON.parse(data)
		if (action === 'request' && request.data.info.musicInfo.songmid === songs[2].id) {
			queueMicrotask(() => native.emit('response', { requestKey: request.requestKey, status: true,
				result: { action: 'musicUrl', data: { url: 'https://audio.test/lx-third.mp3' } } }, generation))
		}
	}
	const h = runtime({ moduleOverrides: { '@/helpers/userApi/lxMusicSourceAdapter': sourceHost.adapter } })
	Object.assign(h.source, api)
	h.facade.addAll(songs); await h.facade.play({ ...songs[0], url: 'https://audio.test/first.mp3' })
	const oldSkip = h.facade.skipToNext(); await settle()
	const requestKey = native.sent.find(request => request.action === 'request').data.requestKey
	native.emit('request', { requestKey: 'old-http', parentRequestKey: requestKey, requestType: 'current',
		url: 'https://audio.test/provider', options: { method: 'GET', timeout: 1000, headers: {} } })
	assert.equal(network.length, 1)
	const newSkip = h.facade.skipToNext()
	try {
		await settle()
		assert.equal(network[0].signal.aborted, true)
		assert.equal(h.player.getActiveMediaItem()?.extras.cymusic.id, songs[2].id)
		const commands = h.calls.player.length
		native.emit('response', { requestKey, status: false, errorMessage: 'late provider failure' })
		http.resolve(new Response('late response')); await settle()
		assert.equal(h.facade.getCurrentMusic().id, songs[2].id)
		assert.equal(h.calls.player.length, commands)
		assert.equal(sourceHost.adapter.inspectRuntime().pendingRequests.size, 0)
	} finally {
		http.resolve(new Response('late response')); sourceHost.facade.destroy()
		await oldSkip; await newSkip
	}
})

for (const [phase, stalledLoad] of [['initialization', 1], ['request reload', 2], ['restoration', 3]]) {
	await suite.check(`Next cancels pending lx ${phase} before the latest song takes the runtime lock`, async () => {
		const http = deferred(), network = [], sourceHost = createSourceFixture({ fetch: (_url, options) => {
			network.push(options); return http.promise
		} })
		const api = await sourceHost.initialized(`navigation-${phase}`), songs = [song(1), song(2), song(3)]
		const native = sourceHost.native, load = native.loadScript.bind(native), send = native.sendAction.bind(native)
		let loads = 0
		// Cache pass, URL request pass, then selected-source restoration all use the real loader.
		native.loadScript = info => {
			const generation = load(info)
			if (++loads !== stalledLoad)
				queueMicrotask(() => native.init(generation, { info: { sources: api.sources } }))
			return generation
		}
		native.sendAction = (action, data, generation) => {
			send(action, data, generation)
			const request = JSON.parse(data)
			if (action === 'request') queueMicrotask(() => native.emit('response', {
				requestKey: request.requestKey, status: true, result: { action: 'musicUrl',
					data: { url: `https://audio.test/${request.data.info.musicInfo.songmid}.mp3` } },
			}, generation))
		}
		const h = runtime({ moduleOverrides: { '@/helpers/userApi/lxMusicSourceAdapter': sourceHost.adapter } })
		Object.assign(h.source, api)
		h.facade.addAll(songs); await h.facade.play({ ...songs[0], url: 'https://audio.test/first.mp3' })
		const oldSkip = h.facade.skipToNext(); await settle()
		const oldRuntime = sourceHost.adapter.inspectRuntime(), oldGeneration = native.generation
		assert.equal(loads, stalledLoad)
		assert.notEqual(oldRuntime.init, null)
		assert.equal(h.player.getActiveMediaItem().extras.cymusic.id, songs[0].id)
		const oldTimeout = [...sourceHost.clock.timers.values()].find(timer => timer.delay === 10000).callback
		const lateInit = native.queue({ action: 'init', generation: oldGeneration, data: 'invalid stale init' })
		native.emit('request', { requestKey: 'init-http', url: 'https://audio.test/init',
			options: { method: 'GET', timeout: 15000, headers: {} } })
		assert.equal(network.length, 1)
		const newSkip = h.facade.skipToNext()
		try {
			await settle()
			assert.equal(h.player.getActiveMediaItem()?.extras.cymusic.id, songs[2].id,
				'Latest target must play without waiting for the obsolete 10-second initialization timeout')
			assertRetired(sourceHost, oldRuntime)
			assert.equal(network[0].signal.aborted, true)
			await oldSkip; await newSkip
			assert.deepEqual(native.sent.filter(event => event.action === 'request')
				.map(event => event.data.data.info.musicInfo.songmid),
				phase === 'restoration' ? [songs[1].id, songs[2].id] : [songs[2].id])
			const current = sourceHost.adapter.inspectRuntime(), commands = h.calls.player.length
			const sent = native.sent.length, destroys = native.destroys.length
			oldTimeout(); lateInit()
			native.init(oldGeneration, { status: false, errorMessage: 'late init failure' })
			http.resolve(new Response('late init HTTP')); await settle()
			assert.equal(sourceHost.adapter.inspectRuntime(), current)
			assert.equal(current.inited, true)
			assert.equal(native.destroys.length, destroys)
			assert.equal(native.sent.length, sent)
			assert.equal(h.calls.player.length, commands)
			assert.equal(h.stores.trackSourceLoadingStore.getValue(), null)
			assert.equal(h.stores.trackSkipLoadingStore.getValue(), null)
			assert.equal(sourceHost.clock.timers.size, 0)
			assert.equal(native.listeners.size, 1)
		} finally {
			http.resolve(new Response('cleanup')); sourceHost.facade.destroy()
			await oldSkip; await newSkip
			sourceHost.facade.destroy()
		}
	})
}

await suite.check('Next and Previous remain clickable while a source is pending', () => {
	const h = runtime()
	h.stores.trackSkipLoadingStore.setValue('next')
	const React = { memo: fn => fn, createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) }
	const { SkipToNextButton, SkipToPreviousButton } = loadModule('src/components/PlayerControls.tsx', {
		react: React,
		'react-native': { ActivityIndicator: 'Spinner', StyleSheet: { create: value => value }, TouchableOpacity: 'Button', View: 'View' },
		'@expo/vector-icons': { FontAwesome6: 'Icon' },
		'@rntp/player': h.player,
		'@/helpers/trackPlayerIndex': { __esModule: true, default: h.facade, ...h.stores },
		'@/hooks/useAppTheme': { useThemeColors: () => ({ text: 'white' }) },
	})
	assert.equal(SkipToNextButton({}).props.disabled, false)
	assert(!SkipToPreviousButton({}).props.disabled)
	assert.equal(SkipToNextButton({ disabled: true }).props.disabled, true)
})

await fixture.dispose()
suite.finish()
