import { assert, checks, deferred, flush, loadModule } from './native-services-fixture.mjs'
import { fakeClock } from './request-fixture.mjs'
import CryptoJS from 'crypto-js'

const { check, finish } = checks()
const images = loadModule('src/utils/imageUtils.ts', {}, { URL })
const policy = loadModule('src/helpers/playlistArtworkPolicy.ts', { '@/utils/imageUtils': images })
const remote = loadModule('src/helpers/userApi/remotePlaylist.ts', { 'expo/fetch': {}, 'crypto-js': CryptoJS, '../playlistArtworkPolicy': policy }, { URL })
const song = (id, extra = {}) => ({ id, platform: 'Netease', title: id, artwork: '', ...extra })
const list = songs => ({ id: 'list', songs, artwork: 'https://old/cover.jpg', coverImg: 'https://old/cover.jpg' })
function fixture(initial, loader = async () => ({ width: 50, height: 50, release() {} })) {
	let lists = [initial]
	const requests = [], details = [], writes = [], clock = fakeClock(), revisions = new Map()
	const stores = { playListsStore: { getValue: () => lists, setValue: next => { lists = next } } }
	const persistence = { set: (key, next) => { writes.push({ key, next }) } }
	const decoder = loadModule('src/helpers/artworkImage.ts', {
		'expo-image': { Image: { loadAsync: uri => { requests.push(uri); return loader(uri) } } },
	}, { ...clock, Date: { now: () => clock.now } })
	const recovery = loadModule('src/helpers/playlistArtworkRecovery.ts', {
		'./artworkImage': decoder,
		'@/player/PlayerStore': stores,
		'@/store/PersistStatus': persistence,
		'@/utils/imageUtils': images, './playlistArtworkPolicy': policy,
		'./neteaseArtwork': { artworkRefreshRevision: track => revisions.get(track.id) ?? 0, repairNeteaseArtwork: async track => {
			details.push(track.id); return { artwork: `https://new/${track.id}.jpg`, candidates: track.alternatives }
		} },
	}, { ...clock, Date: { now: () => clock.now } })
	return { ...recovery, clock, requests, details, writes, revisions, get lists() { return lists }, set lists(next) { lists = next },
		refresh(latest) {
			return loadModule('src/helpers/remotePlaylistStore.ts', {
				'@/player/PlayerStore': stores, '@/store/PersistStatus': persistence,
				'./userApi/remotePlaylist': { ...remote, fetchRemotePlaylist: async () => latest },
				'./playlistArtworkRecovery': recovery,
			}).refreshRemotePlaylist(lists[0].id)
		},
	}
}

await check('explicit playlist refresh recovers at most three head images and promotes first decoded song', async () => {
	const f = fixture(list(Array.from({ length: 2000 }, (_, i) => song(String(i + 1)))))
	await f.recoverPlaylistHeadArtwork('list')
	assert.deepEqual(f.details, ['1', '2', '3'])
	assert.equal(f.requests.length, 3)
	assert.equal(f.lists[0].coverImg, 'https://new/1.jpg')
	assert.equal(f.lists[0].songs[3].artwork, '')
})
await check('failed image retries exact metadata, decoding failure never persists and top order wins', async () => {
	const f = fixture(list([song('1', { artwork: 'https://bad/1.jpg' }), song('2')]), async uri => {
		if (uri.includes('/1.jpg')) throw new Error('not an image')
		return { width: 20, height: 20, release() {} }
	})
	await f.recoverPlaylistHeadArtwork('list')
	assert.equal(f.lists[0].coverImg, 'https://new/2.jpg')
	assert.equal(f.lists[0].songs[0].verifiedArtwork, undefined)
})
await check('newer manual artwork and concurrent library edits survive background completion', async () => {
	const gate = deferred(), initial = list([song('1')]), f = fixture(initial, () => gate.promise)
	const task = f.recoverPlaylistHeadArtwork('list'); await flush()
	f.lists = [{ ...initial, name: 'edited', songs: [song('1', { artwork: 'https://manual/1.jpg', verifiedArtwork: 'https://manual/1.jpg' })] }]
	gate.resolve({ width: 10, height: 10, release() {} }); await task
	assert.equal(f.lists[0].coverImg, 'https://manual/1.jpg')
	assert.equal(f.lists[0].name, 'edited')
})
await check('deleted/reordered playlist ignores stale completion and releases native image', async () => {
	for (const action of ['delete', 'reorder']) {
		const gate = deferred(); let released = 0
		const f = fixture(list([song('1')]), () => gate.promise)
		const task = f.recoverPlaylistHeadArtwork('list'); await flush()
		f.lists = action === 'delete' ? [] : [list([song('2')])]
		gate.resolve({ width: 10, height: 10, release() { released++ } }); await task
		assert.equal(f.writes.length, 0)
		assert.equal(released, 1)
	}
})
await check('custom cover preserved and known verified head images reused without network', async () => {
	const f = fixture({ ...list([song('1', { artwork: 'https://known/1.jpg', verifiedArtwork: 'https://known/1.jpg' })]), customCover: true })
	await f.recoverPlaylistHeadArtwork('list')
	assert.equal(f.requests.length, 0)
	assert.equal(f.lists[0].coverImg, 'https://old/cover.jpg')
})
await check('native image timeout cannot publish late data or release concurrency slots early', async () => {
	const gate = deferred(), f = fixture(list([song('1')]), () => gate.promise)
	const task = f.recoverPlaylistHeadArtwork('list'); await flush()
	f.clock.advance(8000); await task
	const before = JSON.stringify(f.lists)
	gate.resolve({ width: 50, height: 50, release() {} }); await flush()
	assert.equal(JSON.stringify(f.lists), before)
	assert.equal(f.lists[0].songs[0].verifiedArtwork, undefined)
})

await check('unchanged verified head or entirely failed recovery never schedules a library write', async () => {
	const artwork = 'https://known/1.jpg'
	const known = fixture({ ...list([song('1', { artwork, verifiedArtwork: artwork })]), artwork, coverImg: artwork })
	await known.recoverPlaylistHeadArtwork('list')
	assert.equal(known.writes.length, 0)
	const failed = fixture(list([song('1')]), async () => { throw new Error('offline') })
	await failed.recoverPlaylistHeadArtwork('list')
	assert.equal(failed.writes.length, 0)
})
await check('synchronous native decode error does not abort recovery of later head images', async () => {
	const f = fixture(list([song('1'), song('2')]), uri => {
		if (uri.includes('/1.jpg')) throw new Error('native decode rejected')
		return Promise.resolve({ width: 10, height: 10, release() {} })
	})
	await f.recoverPlaylistHeadArtwork('list')
	assert.equal(f.lists[0].coverImg, 'https://new/2.jpg')
})
await check('QQ uses existing artwork without Netease lookup; obsolete binding and superseded jobs cannot publish', async () => {
	const qq = fixture(list([song('1', { platform: 'QQ', artwork: 'https://qq/1.jpg' })]))
	await qq.recoverPlaylistHeadArtwork('list')
	assert.equal(qq.lists[0].coverImg, 'https://qq/1.jpg')
	assert.equal(qq.details.length, 0)
	const first = deferred(), second = deferred()
	const f = fixture(list([song('1')]), () => f.requests.length === 1 ? first.promise : second.promise)
	const stale = f.recoverPlaylistHeadArtwork('list'); await flush()
	const current = f.recoverPlaylistHeadArtwork('list'); await flush()
	second.resolve({ width: 10, height: 10, release() {} }); await current
	first.resolve({ width: 10, height: 10, release() {} }); await stale
	assert.equal(f.writes.length, 1)
	const gate = deferred(), rebound = fixture(list([song('1')]), () => gate.promise)
	const oldBinding = rebound.recoverPlaylistHeadArtwork('list'); await flush()
	rebound.lists = [{ ...rebound.lists[0], remoteBinding: { platform: 'QQ', remoteId: '99' } }]
	gate.resolve({ width: 10, height: 10, release() {} }); await oldBinding
	assert.equal(rebound.writes.length, 0)
})
await check('image flood is limited to two native loads plus 32 waiting, retaining occupied slots after JS timeout', async () => {
	const gate = deferred(); let released = 0
	const f = fixture(list([]), () => gate.promise)
	f.lists = Array.from({ length: 40 }, (_, i) => ({ ...list([song(String(i), { platform: 'QQ', artwork: `https://qq/${i}.jpg` })]), id: String(i) }))
	const tasks = f.lists.map(item => f.recoverPlaylistHeadArtwork(item.id))
	assert.equal(f.requests.length, 2)
	f.clock.advance(8000); await Promise.all(tasks)
	assert.equal(f.requests.length, 2)
	assert.equal(f.writes.length, 0)
	gate.resolve({ width: 10, height: 10, release() { released++ } }); await flush()
	assert.equal(f.requests.length, 2)
	assert.equal(released, 2)
	assert.equal(f.clock.pending, 0)
})
await check('real remote refresh saves metadata before background recovery, preserves newer edits and does not wait for images', async () => {
	const gate = deferred(), binding = { platform: 'Netease', remoteId: '42', sourceUrl: '42' }
	const id = remote.remotePlaylistId(binding)
	const initial = { ...list([song('1')]), id, remoteBinding: binding }
	const f = fixture(initial, () => gate.promise)
	const result = await f.refresh({ ...initial, name: 'refreshed', songs: [song('2'), song('1')] })
	assert.equal(result.name, 'refreshed')
	assert.equal(f.writes.length, 1)
	assert.equal(f.details[0], '2')
	f.lists = [{ ...f.lists[0], name: 'manually edited' }]
	gate.resolve({ width: 10, height: 10, release() {} })
	for (let i = 0; i < 5; i++) await flush()
	assert.equal(f.lists[0].coverImg, 'https://new/2.jpg')
	assert.equal(f.lists[0].name, 'manually edited')
	assert.equal(f.writes.length, 2)
})
await check('image failures cannot reject a successful remote metadata refresh', async () => {
	const binding = { platform: 'Netease', remoteId: '42', sourceUrl: '42' }
	const initial = { ...list([song('1')]), id: remote.remotePlaylistId(binding), remoteBinding: binding }
	const f = fixture(initial, async () => { throw new Error('offline') })
	const result = await f.refresh({ ...initial, name: 'metadata saved' })
	for (let i = 0; i < 5; i++) await flush()
	assert.equal(result.name, 'metadata saved')
	assert.equal(f.lists[0].name, 'metadata saved')
	assert.equal(f.writes.length, 1)
})
await check('failed verified playlist cover repairs only the head and deduplicates repeated mounts/errors', async () => {
	const artwork = 'https://bad/1.jpg'
	const f = fixture({ ...list([song('1', { artwork, verifiedArtwork: artwork }), song('2'), song('3'), song('4')]), artwork, coverImg: artwork })
	await f.recoverPlaylistCoverArtwork('list', [artwork])
	assert.equal(f.lists[0].coverImg, 'https://new/1.jpg')
	assert.equal(f.details.length, 3)
	assert(!f.details.includes('4'))
	const failed = fixture(list([song('1')]), async () => { throw new Error('offline') })
	await Promise.all(Array.from({ length: 10 }, () => failed.recoverPlaylistCoverArtwork('list', ['https://old/cover.jpg'])))
	await failed.recoverPlaylistCoverArtwork('list', ['https://old/cover.jpg'])
	assert.equal(failed.details.length, 1)
	assert.equal(failed.writes.length, 0)
	const custom = fixture({ ...list([song('1')]), customCover: true })
	await custom.recoverPlaylistCoverArtwork('list', ['https://old/cover.jpg'])
	assert.equal(custom.requests.length, 0)
	assert.equal(custom.details.length, 0)
	const second = 'https://known/2.jpg'
	const alternate = fixture({ ...list([song('1', { artwork, verifiedArtwork: artwork }), song('2', { artwork: second, verifiedArtwork: second })]), artwork, coverImg: artwork }, async () => { throw new Error('offline') })
	await alternate.recoverPlaylistCoverArtwork('list', [artwork])
	assert.equal(alternate.lists[0].coverImg, second, 'A failed verified head must not mask a usable second head')
	assert.equal(alternate.lists[0].songs[0].verifiedArtwork, undefined)
})
await check('manual refresh begun during background decode fences both confirmation and failed-marker removal', async () => {
	for (const failedCover of [false, true]) {
		const artwork = 'https://bad/1.jpg', gate = deferred()
		const initial = { ...list([song('1', failedCover ? { artwork, verifiedArtwork: artwork } : {})]), artwork, coverImg: artwork }
		const f = fixture(initial, () => gate.promise)
		const task = f.recoverPlaylistCoverArtwork('list', failedCover ? [artwork] : [])
		await flush()
		assert.equal(f.requests.length, 1)
		f.revisions.set('1', 1)
		if (failedCover) gate.reject(new Error('offline'))
		else gate.resolve({ width: 10, height: 10, release() {} })
		await task
		assert.equal(f.writes.length, 0, 'Background completion cannot confirm or invalidate an image from a newer manual request')
		assert.equal(f.lists[0], initial)
	}
})
await check('automatic head recovery tries later exact-ID candidates rather than giving up on the first bad URL', async () => {
	const f = fixture(list([song('1', { alternatives: ['https://new/1.jpg', 'https://alternate/1.jpg'] })]), async uri => {
		if (uri.startsWith('https://new/')) throw new Error('stale image ID')
		return { width: 10, height: 10, release() {} }
	})
	await f.recoverPlaylistHeadArtwork('list')
	assert.equal(f.lists[0].coverImg, 'https://alternate/1.jpg')
})
await check('many silent exact-ID candidates obey the per-song time budget without releasing hung native slots', async () => {
	const gate = deferred(), f = fixture(list([song('1', { alternatives: [1, 2, 3, 4].map(i => `https://silent/${i}.jpg`) })]), () => gate.promise)
	const task = f.recoverPlaylistHeadArtwork('list'); await flush()
	for (let i = 0; i < 3; i++) { f.clock.advance(8000); await flush() }
	await task
	assert.equal(f.requests.length, 2); assert.equal(f.writes.length, 0)
	gate.resolve({ width: 20, height: 20, release() {} }); await flush()
	assert.equal(f.clock.pending, 0)
})
finish()
