import { createFixture, item } from './file-system-fixture.mjs'
import { assert, checks, deferred, flush } from './native-services-fixture.mjs'

const fixture = createFixture(), { check, finish } = checks()
const song = (id = 'a', extra = {}) => item(id, 'https://audio.test/expired.mp3', { platform: 'tx', songmid: '00000000000001', duration: 180, ...extra })
function runtime(saved = song(), progress = 42, queue = [saved], options) {
	const h = fixture.runtime(options)
	Object.assign(h.player, h.load('node_modules/@rntp/player/src/events/index.ts'))
	h.persistence.set('music.play-list', queue)
	h.persistence.set('music.musicItem', saved)
	h.persistence.set('music.progress', progress)
	h.persistence.set('music.autoCacheLocal', false)
	const facade = h.load('src/helpers/trackPlayerIndex.ts').default
	return { ...h, facade }
}

await check('cold launch restores the historical song and progress paused without audio/lyrics requests', async () => {
	const h = runtime()
	await h.facade.setupTrackPlayer()
	assert.equal(h.facade.getCurrentMusic()?.id, 'a')
	assert.equal(h.facade.getProgress().position, 42)
	assert.equal(h.facade.getProgress().duration, 180)
	assert.equal(h.persistence.get('music.progress'), 42)
	assert.equal(h.stores.playbackIntentStore.getValue(), 'pause')
	assert.equal(h.player.queue.length, 0)
	assert.equal(h.calls.plays, 0)
	assert.equal(h.calls.cache.length, 0)
	await h.facade.setupTrackPlayer()
	assert.equal(h.facade.getProgress().position, 42, 'Repeated setup cannot erase a restored or live session')
})

await check('explicit Play resolves a fresh stream and seeks before output; pause/resume does not seek twice', async () => {
	const h = runtime(); await h.facade.setupTrackPlayer()
	const gate = deferred(); let requests = 0
	const source = { id: 'test', getMusicUrl: () => { requests++; return gate.promise } }
	h.stores.musicApiStore.setValue([source]); h.stores.musicApiSelectedStore.setValue(source)
	const playing = h.facade.play(); await flush()
	assert.equal(requests, 1, 'Do not reuse an expiring saved stream URL')
	assert.equal(h.calls.plays, 0)
	assert.equal(h.facade.getProgress().position, 42)
	gate.resolve('https://audio.test/fresh.mp3'); await playing
	assert.equal(h.facade.getCurrentMusic().url, 'https://audio.test/fresh.mp3')
	const seek = h.calls.player.findIndex(([op]) => op === 'seek')
	const play = h.calls.player.findIndex(([op]) => op === 'play')
	assert(seek >= 0 && seek < play, 'Seek must precede first output')
	assert.equal(h.player.progress.position, 42)
	h.facade.pause(); await h.facade.play()
	assert.equal(h.calls.player.filter(([op]) => op === 'seek').length, 1)
})

await check('changing songs during resume resolution cannot apply the old progress to a different song', async () => {
	const h = runtime(); await h.facade.setupTrackPlayer()
	const gate = deferred()
	const source = { id: 'test', getMusicUrl: () => gate.promise }
	h.stores.musicApiStore.setValue([source]); h.stores.musicApiSelectedStore.setValue(source)
	const resume = h.facade.play(); await flush()
	await h.facade.play(song('b', { url: 'https://audio.test/b.mp3' }))
	gate.resolve('https://audio.test/a.mp3'); await resume
	assert.equal(h.facade.getCurrentMusic().id, 'b')
	assert.equal(h.facade.getProgress().position, 0)
	assert.equal(h.calls.player.filter(([op]) => op === 'seek').length, 0)
})

await check('deleted/cleared history cannot resurrect; bad progress is clamped', async () => {
	const deleted = runtime(song(), 42, [song('b')]); await deleted.facade.setupTrackPlayer()
	assert.equal(deleted.facade.getCurrentMusic(), null)
	for (const progress of [-3, 'bad', 999]) {
		const h = runtime(song(), progress); await h.facade.setupTrackPlayer()
		assert.equal(h.facade.getProgress().position, progress === 999 ? 180 : 0)
		h.facade.clear()
		assert.equal(h.facade.getCurrentMusic(), null)
		assert.equal(h.persistence.get('music.musicItem'), null)
		assert.equal(h.facade.getProgress().position, 0)
	}
})

await check('owned progress events save periodically, pause flushes, stale events cannot overwrite history', async () => {
	const h = runtime(null, 0, []); await h.facade.setupTrackPlayer()
	await h.facade.play(song('b', { url: 'https://audio.test/b.mp3' }))
	const current = h.player.getActiveMediaItem()
	h.player.progress = { position: 17, duration: 180, buffered: 20, cached: 0 }
	h.player.emit(h.player.Event.PlaybackProgressUpdated, { mediaId: current.mediaId, timestamp: Date.now() + 100, position: 17 })
	assert.equal(h.persistence.get('music.progress'), 17)
	h.player.progress.position = 21
	h.facade.pause()
	assert.equal(h.persistence.get('music.progress'), 21)
	h.player.emit(h.player.Event.PlaybackProgressUpdated, { mediaId: 'old', timestamp: Date.now() + 101, position: 99 })
	assert.equal(h.persistence.get('music.progress'), 21)
})

await check('simultaneous startup is coalesced and a clear during asynchronous setup cannot resurrect history', async () => {
	const gate = deferred()
	const h = runtime(song(), 42, [song()], { moduleOverrides: { '@/helpers/localFile': { resolveLocalFile: () => gate.promise } } })
	h.persistence.set('music.playLists', [{ id: 'list', songs: [], artwork: 'file:///cover.jpg' }])
	const first = h.facade.setupTrackPlayer(), second = h.facade.setupTrackPlayer()
	assert.equal(first, second, 'Concurrent setup must share one operation')
	h.facade.clear()
	gate.resolve({ status: 'not-local' }); await first
	assert.equal(h.facade.getCurrentMusic(), null)
	assert.equal(h.facade.getPlayList().length, 0)
	assert.equal(h.persistence.get('music.musicItem'), null)
})
await check('seeking a paused restored song changes display/persistence without a native seek or source lookup', async () => {
	const h = runtime(); await h.facade.setupTrackPlayer()
	h.facade.seekTo(61)
	assert.equal(h.facade.useProgress().position, 61)
	assert.equal(h.persistence.get('music.progress'), 61)
	assert.equal(h.calls.cache.length, 0)
	assert.equal(h.calls.player.filter(([op]) => op === 'seek').length, 0)
})
await check('pause during first resolution installs the source and saved position without output', async () => {
	const h = runtime(); await h.facade.setupTrackPlayer()
	const gate = deferred(), source = { id: 'test', getMusicUrl: () => gate.promise }
	h.stores.musicApiStore.setValue([source]); h.stores.musicApiSelectedStore.setValue(source)
	const task = h.facade.play(); await flush(); h.facade.pause()
	gate.resolve('https://audio.test/fresh.mp3'); await task
	assert.equal(h.calls.plays, 0)
	assert.equal(h.player.progress.position, 42)
	assert.equal(h.persistence.get('music.progress'), 42)
})
await check('failed first resolution retains saved history/progress for retry instead of erasing the restored session', async () => {
	const h = runtime(); await h.facade.setupTrackPlayer()
	const resolver = h.load('src/player/MusicSourceResolver.ts')
	resolver.resolveSource = async () => { throw new Error('offline') }
	await h.facade.play()
	assert.equal(h.facade.getProgress().position, 42)
	assert.equal(h.persistence.get('music.progress'), 42)
	assert.equal(h.persistence.get('music.musicItem').id, 'a')
	resolver.resolveSource = async () => ({ url: 'https://audio.test/retry.mp3' })
	await h.facade.play()
	assert.equal(h.player.progress.position, 42)
})
await check('progress writes throttle, background flushes immediately, Stop preserves history against reset-to-zero ticks', async () => {
	const h = runtime(null, 0, []); await h.facade.setupTrackPlayer()
	await h.facade.play(song('b', { url: 'https://audio.test/b.mp3' }))
	const current = h.player.getActiveMediaItem()
	const tick = position => {
		h.player.progress.position = position
		h.player.emit(h.player.Event.PlaybackProgressUpdated, { mediaId: current.mediaId, timestamp: Date.now() + 100, position })
	}
	tick(15); tick(16)
	assert.equal(h.persistence.get('music.progress'), 15)
	h.appState.emit('inactive')
	assert.equal(h.persistence.get('music.progress'), 16)
	tick(19); h.facade.stop()
	assert.equal(h.persistence.get('music.progress'), 19)
	const now = Date.now
	try { Date.now = () => now() + 6000; tick(0) } finally { Date.now = now }
	assert.equal(h.persistence.get('music.progress'), 19)
	h.appState.emit('background')
	assert.equal(h.persistence.get('music.progress'), 19)
})
await check('restoration preserves shuffle order, repeat preference and speed without resetting stored values', async () => {
	const queue = [song('b'), song('a'), song('c')], h = runtime(song(), 42, queue)
	h.persistence.set('music.rate', 1.25); h.persistence.set('music.repeatMode', 'shuffle')
	await h.facade.setupTrackPlayer()
	assert.deepEqual(h.facade.getPlayList().map(song => song.id), ['b', 'a', 'c'])
	assert.equal(h.stores.repeatModeStore.getValue(), 'shuffle')
	assert.equal(h.persistence.get('music.repeatMode'), 'shuffle')
	assert.equal(h.player.rate, 1.25)
	assert.equal(h.persistence.get('music.rate'), 1.25)
})
await fixture.dispose()
finish()
