import { createFixture, item } from './file-system-fixture.mjs'
import { assert, checks, deferred, flush, loadModule } from './native-services-fixture.mjs'

const fixture = createFixture(), suite = checks()
const song = id => item(String(id).padStart(14, '0'), undefined, { platform: 'tx' })
function runtime(options) {
	const h = fixture.runtime(options)
	Object.assign(h.player, h.load('node_modules/@rntp/player/src/events/index.ts'))
	const source = { id: 'test', name: 'test', getMusicUrl: async () => 'https://audio.test/default.mp3' }
	const facade = h.load('src/helpers/trackPlayerIndex.ts').default
	const configure = () => {
		h.stores.musicApiSelectedStore.setValue(source)
		h.stores.musicApiStore.setValue([source])
		h.stores.autoCacheLocalStore.setValue(false)
	}
	configure()
	return { ...h, source, facade, resolver: h.load('src/player/MusicSourceResolver.ts'), async setup() { await facade.setupTrackPlayer(); configure() } }
}
async function settle() {
	for (let i = 0; i < 5; i++) { await flush(); await new Promise(setImmediate) }
}
function nativeError(h) {
	h.player.state = 'error'
	h.player.emit(h.player.Event.PlaybackError, { code: 'network' })
}

await suite.check('a failed complete resolution is retried once and can recover the same song', async () => {
	const h = runtime(), first = song(1), next = song(2), requests = []
	h.source.getMusicUrl = async (_title, _artist, mid) => {
		requests.push(mid)
		if (requests.length === 1) throw new Error('Network request failed')
		return 'https://audio.test/recovered.mp3'
	}
	h.facade.addAll([first, next])
	await h.facade.play(first)
	assert.deepEqual(requests, [first.id, first.id])
	assert.equal(h.facade.getCurrentMusic().id, first.id)
	assert.equal(h.facade.getCurrentMusic().url, 'https://audio.test/recovered.mp3')
})

await suite.check('two resolution failures advance once in the original queue without deleting songs', async () => {
	const h = runtime(), first = song(1), next = song(2), requests = []
	h.source.getMusicUrl = async (_title, _artist, mid) => {
		requests.push(mid)
		if (mid === first.id) throw new Error('Network request failed')
		return 'https://audio.test/next.mp3'
	}
	h.facade.addAll([first, next])
	const queue = h.facade.getPlayList()
	await h.facade.play(first)
	assert.deepEqual(requests, [first.id, first.id, next.id])
	assert.equal(h.facade.getCurrentMusic().id, next.id)
	assert.equal(h.facade.getPlayList(), queue)
	assert.equal(h.stores.playbackFailureStore.getValue(), false)
})

await suite.check('native error shares one re-resolution allowance and advances on the second failure', async () => {
	const h = runtime(); await h.setup()
	const first = song(1), next = song(2), requests = []
	h.source.getMusicUrl = async (_title, _artist, mid) => {
		requests.push(mid)
		return `https://audio.test/${mid}-${requests.length}.mp3`
	}
	h.facade.addAll([first, next]); await h.facade.play(first)
	const fail = () => { h.player.state = 'error'; h.player.emit(h.player.Event.PlaybackError, { code: 'network' }) }
	fail(); await settle()
	assert.deepEqual(requests, [first.id, first.id])
	fail(); await settle()
	assert.deepEqual(requests, [first.id, first.id, next.id])
	assert.equal(h.facade.getCurrentMusic().id, next.id)
})

await suite.check('a native error after the resolution retry advances without granting a third resolution', async () => {
	const h = runtime(); await h.setup()
	const first = song(1), next = song(2), requests = []
	h.source.getMusicUrl = async (_title, _artist, mid) => {
		requests.push(mid)
		if (requests.length === 1) throw new Error('Network request failed')
		return `https://audio.test/${mid}-${requests.length}.mp3`
	}
	h.facade.addAll([first, next]); await h.facade.play(first)
	nativeError(h); await settle()
	assert.deepEqual(requests, [first.id, first.id, next.id])
	assert.equal(h.facade.getCurrentMusic().id, next.id)
})

await suite.check('failed fresh resolution during native recovery advances without adding a separate resolver retry', async () => {
	const h = runtime(); await h.setup()
	const first = song(1), next = song(2), requests = []
	h.source.getMusicUrl = async (_title, _artist, mid) => {
		requests.push(mid)
		if (requests.length === 2) throw new Error('Network request failed')
		return `https://audio.test/${mid}-${requests.length}.mp3`
	}
	h.facade.addAll([first, next]); await h.facade.play(first)
	nativeError(h); nativeError(h); await settle()
	assert.deepEqual(requests, [first.id, first.id, next.id])
	assert.equal(h.facade.getCurrentMusic().id, next.id)
})

await suite.check('retry means one whole resolver round including existing source and quality fallback', async () => {
	const h = runtime(), requests = []
	h.stores.qualityStore.setValue('320k')
	const api = id => ({ id, sources: { tx: { actions: ['musicUrl'], qualitys: ['320k', '128k'] } }, getMusicUrl: async (_title, _artist, mid, quality) => {
		requests.push([id, quality])
		if (requests.length <= 4) throw new Error('Network request failed')
		return 'https://audio.test/recovered.mp3'
	} })
	const selected = api('first'), fallback = api('fallback')
	h.stores.musicApiSelectedStore.setValue(selected); h.stores.musicApiStore.setValue([selected, fallback])
	await h.facade.play(song(1))
	assert.deepEqual(requests, [['first', '320k'], ['first', '128k'], ['fallback', '320k'], ['fallback', '128k'], ['first', '320k']])
	assert.equal(h.facade.getCurrentMusic().url, 'https://audio.test/recovered.mp3')
})

await suite.check('missing, disabled and unsupported sources stop on the current song instead of draining the queue', async () => {
	for (const configuration of ['missing', 'disabled', 'unsupported']) {
		const h = runtime(), songs = [song(1), song(2)]
		if (configuration === 'missing') h.stores.musicApiSelectedStore.setValue(null)
		if (configuration === 'disabled') h.source.enabled = false
		if (configuration === 'unsupported') h.source.sources = { tx: null }
		h.facade.addAll(songs); await h.facade.play(songs[0])
		assert.equal(h.facade.getCurrentMusic().id, songs[0].id, configuration)
		assert.equal(h.stores.playbackFailureReasonStore.getValue(), 'no_source', configuration)
		assert.equal(h.stores.trackSourceLoadingStore.getValue(), null)
	}
})

await suite.check('unavailable metadata and missing local files skip directly while preserving queue entries', async () => {
	for (const fields of [{ unavailable: true }, { url: 'file:///missing/fixture-song.mp3' }]) {
		const h = runtime(), first = { ...song(1), ...fields }, next = song(2), requests = []
		h.source.getMusicUrl = async (_title, _artist, mid) => { requests.push(mid); return 'https://audio.test/next.mp3' }
		h.facade.addAll([first, next]); const queue = h.facade.getPlayList()
		await h.facade.play(first)
		assert.deepEqual(requests, [next.id]); assert.equal(h.facade.getCurrentMusic().id, next.id)
		assert.equal(h.facade.getPlayList(), queue)
	}
})

await suite.check('three consecutive songs with exhausted network retries stop the failure chain', async () => {
	const h = runtime(), songs = Array.from({ length: 30 }, (_, i) => song(i)), requests = []
	h.source.getMusicUrl = async (_title, _artist, mid) => { requests.push(mid); throw new Error('Network request failed') }
	h.facade.addAll(songs); await h.facade.play(songs[0])
	assert.deepEqual(requests, songs.slice(0, 3).flatMap(track => [track.id, track.id]))
	assert.equal(h.stores.playbackRecoveryStore.getValue(), 'exhausted')
	assert.equal(h.stores.playbackFailureReasonStore.getValue(), 'network')
	assert.equal(h.facade.isCurrentTrackRetryable(), true)
})

await suite.check('ordinary non-network failures reset the consecutive network-song count', async () => {
	const h = runtime(), songs = Array.from({ length: 6 }, (_, i) => song(i)), requests = []
	h.source.getMusicUrl = async (_title, _artist, mid) => {
		requests.push(mid)
		if (mid === songs[5].id) return 'https://audio.test/recovered.mp3'
		throw new Error(mid === songs[2].id ? 'INVALID_SOURCE' : 'Network request failed')
	}
	h.facade.addAll(songs); await h.facade.play(songs[0])
	assert.equal(requests.length, 11)
	assert.equal(h.facade.getCurrentMusic().id, songs[5].id)
})

await suite.check('ordinary failures traverse at most twenty distinct songs even in single-repeat', async () => {
	const h = runtime(), songs = Array.from({ length: 40 }, (_, i) => song(i)), requests = []
	h.source.getMusicUrl = async (_title, _artist, mid) => { requests.push(mid); throw new Error('INVALID_SOURCE') }
	h.stores.repeatModeStore.setValue('single'); h.facade.addAll(songs)
	const queue = h.facade.getPlayList(); await h.facade.play(songs[0])
	assert.deepEqual(requests, songs.slice(0, 20).flatMap(track => [track.id, track.id]))
	assert.equal(h.facade.getPlayList(), queue); assert.equal(h.stores.repeatModeStore.getValue(), 'single')
	assert.equal(h.stores.playbackRecoveryStore.getValue(), 'exhausted')
})

await suite.check('same IDs on different platforms remain distinct in failure traversal', async () => {
	const h = runtime({ moduleOverrides: { axios: { post: async () => ({ data: { code: 0, req_1: { code: 0, data: { body: { song: {
		list: [{ mid: song(1).id, title: 'Second', singer: [{ name: 'Fixture artist' }], album: { name: 'Regression' }, interval: 15 }],
	} } } } } }) } } }), first = { ...song(1), title: 'First' }, next = { ...song(1), platform: 'wy', title: 'Second' }, requests = []
	h.source.getMusicUrl = async title => {
		requests.push(title)
		if (title === 'First') throw new Error('INVALID_SOURCE')
		return 'https://audio.test/second.mp3'
	}
	h.facade.addAll([first, next]); await h.facade.play(first)
	assert.deepEqual(requests, ['First', 'First', 'Second'])
	assert.equal(h.facade.getCurrentMusic().platform, 'wy')
})

await suite.check('queue exhaustion visits each song only once and retains the final reason and manual retry', async () => {
	const h = runtime(), songs = [song(1), song(2)], requests = []
	h.source.getMusicUrl = async (_title, _artist, mid) => { requests.push(mid); throw new Error('INVALID_SOURCE') }
	h.facade.addAll(songs); await h.facade.play(songs[0])
	assert.deepEqual(requests, songs.flatMap(track => [track.id, track.id]))
	assert.equal(h.stores.playbackRecoveryStore.getValue(), 'exhausted')
	assert.equal(h.stores.playbackFailureReasonStore.getValue(), 'invalid_source')
	assert.equal(h.facade.isCurrentTrackRetryable(), true)
	h.source.getMusicUrl = async () => 'https://audio.test/manual.mp3'
	await h.facade.retryCurrentTrack()
	assert.equal(h.facade.getCurrentMusic().url, 'https://audio.test/manual.mp3')
	assert.equal(h.stores.playbackRecoveryStore.getValue(), null)
})

await suite.check('preload resolution failure cannot start recovery or change current playback', async () => {
	const h = runtime(), first = song(1), next = song(2)
	h.facade.addAll([first, next]); await h.facade.play(first)
	const current = h.facade.getCurrentMusic(), queue = h.player.queue, commands = h.calls.player.length
	h.source.getMusicUrl = async () => { throw new Error('Network request failed') }
	await assert.rejects(h.resolver.resolveSource(next, { requestType: 'preload' }))
	assert.equal(h.facade.getCurrentMusic(), current); assert.equal(h.player.queue, queue)
	assert.equal(h.calls.player.length, commands); assert.equal(h.stores.playbackRecoveryStore.getValue(), null)
	assert.equal(h.player.isPlaying(), true)
})

await suite.check('owned playback progress ends a failure chain while preserving the used song retry allowance', async () => {
	const originalNow = Date.now
	let time = originalNow()
	Date.now = () => time
	try {
		const h = runtime(); await h.setup()
		const songs = [song(1), song(2), song(3)], requests = []
		h.source.getMusicUrl = async (_title, _artist, mid) => {
			requests.push(mid)
			if (mid === songs[0].id) throw new Error('Network request failed')
			return `https://audio.test/${mid}-${requests.length}.mp3`
		}
		h.facade.addAll(songs); await h.facade.play(songs[0])
		nativeError(h); await settle()
		assert.deepEqual(requests, [songs[0].id, songs[0].id, songs[1].id, songs[1].id])
		time += 180000
		h.player.emit(h.player.Event.PlaybackProgressUpdated, { mediaId: h.player.queue[0].mediaId, position: 3, timestamp: time })
		nativeError(h); await settle()
		assert.deepEqual(requests, [songs[0].id, songs[0].id, songs[1].id, songs[1].id, songs[2].id])
		assert.equal(h.facade.getCurrentMusic().id, songs[2].id)
	} finally { Date.now = originalNow }
})

await suite.check('pause, stop, selection, queue edits and preference changes retire a delayed retry', async () => {
	for (const action of ['pause', 'stop', 'selection', 'append', 'remove-other', 'remove-current', 'clear', 'source', 'quality']) {
		const gate = deferred(), h = runtime({ moduleOverrides: { '@/utils/delay': () => gate.promise } })
		const first = song(1), next = { ...song(2), url: 'https://audio.test/next.mp3' }, requests = []
		h.source.getMusicUrl = async (_title, _artist, mid) => { requests.push(mid); throw new Error('Network request failed') }
		h.facade.addAll([first, next]); const task = h.facade.play(first); await settle()
		assert.equal(h.stores.playbackRecoveryStore.getValue(), 'retrying', action)
		if (action === 'selection') await h.facade.play(next)
		else if (action === 'append') h.facade.add(song(3))
		else if (action === 'remove-other') await h.facade.remove(next)
		else if (action === 'remove-current') await h.facade.remove(first)
		else if (action === 'source') h.stores.musicApiSelectedStore.setValue({ ...h.source, id: 'changed' })
		else if (action === 'quality') h.stores.qualityStore.setValue('flac')
		else await h.facade[action]()
		const commands = h.calls.player.length, current = h.facade.getCurrentMusic()
		gate.resolve(); await task; await settle()
		assert.deepEqual(requests, [first.id], action)
		assert.equal(h.facade.getCurrentMusic(), current, action)
		assert.equal(h.calls.player.length, commands, action)
		assert.equal(h.stores.playbackRecoveryStore.getValue(), null, action)
		assert.equal(h.stores.trackSourceLoadingStore.getValue(), null, action)
		if (action === 'remove-current') assert.equal(h.player.isPlaying(), true, 'Removing current during recovery preserves Play intent')
	}
})

await suite.check('late automatic resolution success or failure cannot override pause, stop or newer selection', async () => {
	for (const action of ['pause', 'stop', 'selection', 'queue', 'source', 'quality']) {
		for (const outcome of ['success', 'failure']) {
			const h = runtime(), pending = deferred(), first = song(1), next = { ...song(2), url: 'https://audio.test/next.mp3' }
			let requests = 0
			h.source.getMusicUrl = async () => { if (++requests === 1) throw new Error('Network request failed'); return pending.promise }
			h.facade.addAll([first, next]); const task = h.facade.play(first); await settle()
			assert.equal(requests, 2)
			if (action === 'selection') await h.facade.play(next)
			else if (action === 'queue') h.facade.add(song(3))
			else if (action === 'source') h.stores.musicApiSelectedStore.setValue({ ...h.source, id: 'changed' })
			else if (action === 'quality') h.stores.qualityStore.setValue('flac')
			else h.facade[action]()
			const commands = h.calls.player.length, current = h.facade.getCurrentMusic()
			if (outcome === 'success') pending.resolve('https://audio.test/late.mp3')
			else pending.reject(new Error('Network request failed'))
			await task; await settle()
			assert.equal(requests, 2, `${action}/${outcome}`)
			assert.equal(h.facade.getCurrentMusic(), current, `${action}/${outcome}`)
			assert.equal(h.calls.player.length, commands, `${action}/${outcome}`)
			assert.equal(h.stores.trackSourceLoadingStore.getValue(), null)
			assert.equal(h.stores.playbackRecoveryStore.getValue(), null)
		}
	}
})

await suite.check('preference invalidation cannot be undone by switching settings away and back during retry', async () => {
	for (const preference of ['qualityStore', 'musicApiSelectedStore', 'musicApiStore']) {
		const listeners = new Set(), h = runtime({ moduleOverrides: { '@/player/preparationInvalidation': {
			onPreparationInvalidated: callback => { listeners.add(callback); return () => listeners.delete(callback) },
		} } }); await h.setup()
		const pending = deferred(), first = song(1)
		let requests = 0
		h.source.getMusicUrl = async () => { if (++requests === 1) throw new Error('Network request failed'); return pending.promise }
		const task = h.facade.play(first); await settle()
		const before = h.stores[preference].getValue(), changed = preference === 'qualityStore' ? 'flac'
			: preference === 'musicApiSelectedStore' ? { ...before, id: 'changed' } : [...before, { ...h.source, id: 'changed' }]
		h.stores[preference].setValue(changed); for (const invalidate of listeners) invalidate()
		h.stores[preference].setValue(before); for (const invalidate of listeners) invalidate()
		pending.resolve('https://audio.test/late.mp3'); await task
		assert.equal(h.player.queue.length, 0, preference)
		assert.equal(requests, 2, preference)
		assert.equal(h.stores.playbackRecoveryStore.getValue(), null, preference)
		assert.equal(h.stores.trackSourceLoadingStore.getValue(), null, preference)
	}
})

await suite.check('resolution budget includes the retry interval and caps the second round at the remaining time', async () => {
	const originalNow = Date.now
	let time = originalNow()
	Date.now = () => time
	try {
		const h = runtime({ moduleOverrides: { '@/utils/delay': async () => { time += 500 } } }), first = song(1)
		let requests = 0
		h.source.getMusicUrl = () => { requests++; return new Promise(() => {}) }
		const startedAt = time, task = h.facade.play(first); await settle()
		time += 30000
		await h.calls.timers.find(timer => timer.delay === 30000).callback(); await settle()
		const deadlines = h.calls.timers.filter(timer => timer.delay > 10000)
		assert.equal(deadlines[0].delay, 30000)
		assert.equal(deadlines[1].delay, 29500)
		time += 29500
		await deadlines[1].callback(); await task
		assert.equal(requests, 2)
		assert.equal(time - startedAt, 60000)
		assert.equal(h.stores.playbackRecoveryStore.getValue(), 'exhausted')
	} finally { Date.now = originalNow }
})

await suite.check('the continuous failure chain stops within 120 seconds and does not start another song', async () => {
	const originalNow = Date.now
	let time = originalNow()
	Date.now = () => time
	try {
		const h = runtime({ moduleOverrides: { '@/utils/delay': async () => { time += 500 } } }), songs = [song(1), song(2), song(3)], requests = []
		h.resolver.resolveSource = async (track, options) => { requests.push([track.id, options.timeoutMs]); time += options.timeoutMs; throw new Error('INVALID_SOURCE') }
		const startedAt = time
		h.facade.addAll(songs); await h.facade.play(songs[0])
		assert.deepEqual(requests, [[songs[0].id, 30000], [songs[0].id, 29500], [songs[1].id, 30000], [songs[1].id, 29500]])
		assert.equal(h.stores.playbackRecoveryStore.getValue(), 'exhausted')
		assert.equal(time - startedAt, 120000)
	} finally { Date.now = originalNow }
})

await suite.check('native stall deadlines use the failure chain remaining time instead of adding another 45 seconds', async () => {
	const originalNow = Date.now
	let time = originalNow()
	Date.now = () => time
	try {
		const h = runtime({ moduleOverrides: { '@/utils/delay': async () => { time += 500 } } }); await h.setup()
		const songs = [song(1), song(2), song(3)], requests = [], originalPlay = h.player.play
		h.player.play = () => { originalPlay(); h.player.state = 'buffering'; h.player.playing = false }
		h.resolver.resolveSource = async track => {
			requests.push(track.id)
			time += requests.length === 4 ? 1000 : 20000
			if (track.id === songs[0].id) throw new Error('INVALID_SOURCE')
			return { url: `https://audio.test/attempt-${requests.length}.mp3`, wasCached: false }
		}
		const startedAt = time
		h.facade.addAll(songs); await h.facade.play(songs[0])
		assert.equal(time - startedAt, 60500)
		const firstStall = h.calls.timers.findLast(timer => timer.delay === 45000 && !timer.cleared)
		assert(firstStall)
		time += firstStall.delay; await firstStall.callback()
		assert.equal(time - startedAt, 107000)
		const finalStall = h.calls.timers.findLast(timer => timer.delay === 13000 && !timer.cleared)
		assert(finalStall, 'The last load receives only the chain remaining 13 seconds')
		time += finalStall.delay; await finalStall.callback()
		assert.equal(time - startedAt, 120000)
		assert.deepEqual(requests, [songs[0].id, songs[0].id, songs[1].id, songs[1].id])
		assert.equal(h.stores.playbackRecoveryStore.getValue(), 'exhausted')
		assert.equal(h.player.queue.length, 0)
	} finally { Date.now = originalNow }
})

await suite.check('actual bilingual status shows one retry and a safe exhausted reason, with no plugin details', async () => {
	const gate = deferred(), h = runtime({ moduleOverrides: { '@/utils/delay': () => gate.promise } })
	h.source.getMusicUrl = async () => { throw new Error('Network request failed https://audio.test/?secret=fixture-only') }
	const task = h.facade.play(song(1)); await settle()
	for (const language of ['zh', 'en']) {
		const React = { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) }
		const { PlaybackStatus } = loadModule('src/components/PlaybackStatus.tsx', {
			'react-native': { ActivityIndicator: 'Spinner', Pressable: 'Pressable', Text: 'Text', View: 'View' },
			'@rntp/player': { PlaybackState: h.player.PlaybackState, useIsPlaying: () => false, usePlaybackState: () => h.player.state },
			'@/helpers/trackPlayerIndex': h.load('src/helpers/trackPlayerIndex.ts'),
			'@/hooks/useAppTheme': { useThemeColors: () => ({}) },
			'@/locales/playbackStatus': loadModule('src/locales/playbackStatus.ts', { '@/utils/i18n': { nowLanguage: { useValue: () => language } } }),
		}, { React })
		const retrying = JSON.stringify(PlaybackStatus())
		assert.match(retrying, /1\/1/); assert(!retrying.includes('secret='))
		if (language === 'zh') { gate.resolve(); await task }
		// Inspect terminal state in both languages, then restore retry text for the next rendering.
		h.stores.playbackRecoveryStore.setValue('exhausted'); h.stores.playbackFailureStore.setValue(true)
		const exhausted = JSON.stringify(PlaybackStatus())
		assert.match(exhausted, language === 'zh' ? /自动恢复已停止/ : /Automatic recovery stopped/)
		assert(!exhausted.includes('secret=')); assert(!exhausted.includes('audio.test'))
		h.stores.playbackRecoveryStore.setValue('retrying'); h.stores.playbackFailureStore.setValue(false)
	}
})

await fixture.dispose()
suite.finish()
