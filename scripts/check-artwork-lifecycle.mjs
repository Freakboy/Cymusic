/* eslint-disable react/prop-types -- JS fixture drives production hooks; it is not an app component. */
import React from 'react'
import { act, create } from 'react-test-renderer'
import { assert, checks, deferred, flush, loadModule } from './native-services-fixture.mjs'
import { fakeClock } from './request-fixture.mjs'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { check, finish } = checks()
const images = loadModule('src/utils/imageUtils.ts', {}, { URL })
const policy = loadModule('src/helpers/playlistArtworkPolicy.ts', { '@/utils/imageUtils': images })
const song = (id, artwork = '') => ({ id, platform: 'Netease', artwork })

function fixture(loader = async () => ({ width: 20, height: 20, release() {} })) {
	const clock = fakeClock(), stored = new Map(), loads = []
	const { GlobalState } = loadModule('src/utils/stateMapper.ts', { react: React })
	const persistence = { get: key => JSON.parse(stored.get(key) ?? 'null'), set: (key, value) => stored.set(key, JSON.stringify(value)) }
	const queue = loadModule('src/store/playList.ts', { '@/utils/stateMapper': { GlobalState }, '@/store/PersistStatus': persistence })
	const stores = { playListsStore: new GlobalState([]), importedLocalMusicStore: new GlobalState([]), currentMusicStore: new GlobalState(null) }
	const decoder = loadModule('src/helpers/artworkImage.ts', { 'expo-image': { Image: { loadAsync: loader } } }, { ...clock })
	const helper = loadModule('src/helpers/neteaseArtwork.ts', {
		'@/player/PlayerStore': stores, '@/store/PersistStatus': persistence, '@/store/playList': queue,
		'@/utils/imageUtils': images, './playlistArtworkPolicy': policy,
		'./userApi/remotePlaylist': { neteaseImage: () => '', normalizeNeteaseSong: value => ({ artwork: value.album.picUrl }),
			requestJson: async () => ({ songs: [{ id: 1, album: { picUrl: 'https://good/first.jpg' } }] }) },
	}, { URL, ...clock, Date: { now: () => clock.now } })
	const list = { getRef: () => ({ props: { data: stores.playListsStore.getValue()[0]?.songs ?? [] }, computeVisibleIndices: () => ({ startIndex: 0, endIndex: 2 }) }) }
	const { useTrackArtwork } = loadModule('src/hooks/useTrackArtwork.ts', {
		react: React, '@shopify/flash-list': { useFlashListContext: () => list },
		'@/constants/images': { unknownTrackImageUri: 'asset:default' }, '@/utils/imageUtils': images, '@/helpers/neteaseArtwork': helper,
	}, { ...clock })
	// Native/cache boundary: a view loads when its source changes, NOT when JS metadata changes.
	function NativeImage(props) {
		const uri = props.source.uri, onLoad = React.useRef(props.onLoad)
		onLoad.current = props.onLoad
		React.useLayoutEffect(() => { loads.push(uri); onLoad.current() }, [uri])
		return React.createElement('image', props)
	}
	function Row({ track }) {
		const artwork = useTrackArtwork(track)
		return React.createElement(NativeImage, { ...artwork, key: `${track.platform}:${track.id}:${artwork.source.uri}` })
	}
	function Screen() {
		const lists = stores.playListsStore.useValue(), tracks = queue.usePlayList()
		return React.createElement(React.Fragment, null,
			...lists[0].songs.slice(0, 1).map(track => React.createElement(Row, { key: `library:${track.id}`, track })),
			...tracks.map(track => React.createElement(Row, { key: `queue:${track.id}`, track })))
	}
	return { clock, stored, loads, stores, queue, helper, decoder, Screen }
}

await check('loaded artwork stays stable after real store propagation without a second native load event', async () => {
	for (const initialArtwork of ['https://good/first.jpg', '']) {
		const f = fixture(), track = song('1', initialArtwork)
		f.stores.playListsStore.setValue([{ id: 'list', songs: [track] }]); f.queue.setPlayList([track])
		let tree
		await act(async () => { tree = create(React.createElement(f.Screen)); await flush() })
		await act(async () => { f.clock.advance(250); await flush() })
		assert.equal(f.stores.playListsStore.getValue()[0].coverImg, 'https://good/first.jpg')
		const loads = f.loads.length
		await act(async () => { f.clock.advance(8000); await flush() })
		assert.equal(f.loads.length, loads, 'A verified source must not time out/reload after its metadata propagates')
		assert(tree.root.findAllByType('image').every(image => image.props.source.uri === 'https://good/first.jpg'))
		await act(async () => tree.unmount())
	}
})

await check('manual first head replaces third cover, survives store propagation, leaving and remount', async () => {
	const f = fixture(), first = song('1', 'https://old/first.jpg'), third = { ...song('3', 'https://good/third.jpg'), verifiedArtwork: 'https://good/third.jpg' }
	f.stores.playListsStore.setValue([{ id: 'list', artwork: third.artwork, coverImg: third.artwork, songs: [first, song('2'), third] }])
	f.queue.setPlayList([first])
	let tree
	await act(async () => { tree = create(React.createElement(f.Screen)); await flush() })
	await act(async () => { await f.helper.refreshTrackArtwork(first, f.decoder.verifyArtworkImage); await flush() })
	assert.equal(f.stores.playListsStore.getValue()[0].coverImg, 'https://good/first.jpg')
	const loads = f.loads.length
	await act(async () => { f.clock.advance(8000); await flush() })
	assert.equal(f.loads.length, loads, 'Manual success must not bounce through the placeholder after store propagation')
	await act(async () => tree.unmount())
	const saved = JSON.parse(f.stored.get('music.playLists'))
	assert.equal(saved[0].songs[0].verifiedArtwork, 'https://good/first.jpg')
	assert.equal(saved[0].coverImg, 'https://good/first.jpg')
	f.stores.playListsStore.setValue(saved)
	await act(async () => { tree = create(React.createElement(f.Screen)); await flush() })
	assert(tree.root.findAllByType('image').every(image => image.props.source.uri === 'https://good/first.jpg'))
	await act(async () => tree.unmount())
})
await check('manual refresh reports success only after native decode and synchronous persistence even without a mounted row', async () => {
	const gate = deferred(); let released = 0
	const f = fixture(() => gate.promise), track = song('1')
	f.stores.playListsStore.setValue([{ id: 'list', songs: [track] }])
	let complete = false
	const task = f.helper.refreshTrackArtwork(track, f.decoder.verifyArtworkImage).then(result => { complete = true; return result })
	await flush()
	assert.equal(complete, false, 'Candidate lookup alone is not manual success')
	assert.equal(f.stored.has('music.playLists'), false)
	gate.resolve({ width: 20, height: 20, release() { released++ } })
	assert.equal(await task, true)
	assert.equal(released, 1)
	assert.equal(JSON.parse(f.stored.get('music.playLists'))[0].coverImg, 'https://good/first.jpg')
})
await check('native decode rejection never reports manual success or overwrites a saved cover', async () => {
	const f = fixture(async () => { throw new Error('not an image') }), track = song('1', 'https://old/first.jpg')
	const original = { id: 'list', songs: [{ ...track, verifiedArtwork: track.artwork }], coverImg: track.artwork }
	f.stores.playListsStore.setValue([original])
	assert.equal(await f.helper.refreshTrackArtwork(track, f.decoder.verifyArtworkImage), false)
	assert.equal(f.stores.playListsStore.getValue()[0], original)
	assert.equal(f.stored.size, 0)
})
await check('superseded manual native decodes cannot publish; latest success persists without any native view callbacks', async () => {
	const first = deferred(), second = deferred(); let loads = 0
	const f = fixture(() => ++loads === 1 ? first.promise : second.promise), track = song('1')
	f.stores.playListsStore.setValue([{ id: 'list', songs: [track] }])
	const a = f.helper.refreshTrackArtwork(track, f.decoder.verifyArtworkImage); await flush()
	const b = f.helper.refreshTrackArtwork(track, f.decoder.verifyArtworkImage); await flush()
	first.resolve({ width: 20, height: 20, release() {} }); assert.equal(await a, false)
	assert.equal(f.stored.size, 0)
	second.resolve({ width: 20, height: 20, release() {} }); assert.equal(await b, true)
	assert.equal(JSON.parse(f.stored.get('music.playLists'))[0].songs[0].artwork, 'https://good/first.jpg')
})
await check('manual decode timeout returns failure, retains its native slot and rejects late completion', async () => {
	const gate = deferred(); let released = 0
	const f = fixture(() => gate.promise), track = song('1')
	f.stores.playListsStore.setValue([{ id: 'list', songs: [track] }])
	const task = f.helper.refreshTrackArtwork(track, f.decoder.verifyArtworkImage); await flush()
	f.clock.advance(8000); assert.equal(await task, false)
	gate.resolve({ width: 20, height: 20, release() { released++ } }); await flush()
	assert.equal(released, 1); assert.equal(f.stored.size, 0)
})
await check('whole manual operation times out even if a verifier/queue never resolves; late success is fenced', async () => {
	const f = fixture(), gate = deferred(), track = song('1')
	f.stores.playListsStore.setValue([{ id: 'list', songs: [track] }])
	const task = f.helper.refreshTrackArtwork(track, () => gate.promise); await flush()
	f.clock.advance(24000); assert.equal(await task, false)
	gate.resolve(true); await flush()
	assert.equal(f.stored.size, 0); assert.equal(f.clock.pending, 0)
})
finish()
