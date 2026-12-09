import { createFixture, item } from './file-system-fixture.mjs'
import { assert, checks, deferred, flush, loadModule } from './native-services-fixture.mjs'

const { check, finish } = checks(), fixture = createFixture()
const song = id => item(id, undefined, { platform: 'tx' })
const classifier = loadModule('src/player/sourceFailure.ts', {})
function runtime() {
	const h = fixture.runtime()
	h.stores.autoCacheLocalStore.setValue(false)
	const source = { id: 'source', name: 'test', getMusicUrl: async () => { throw new Error('NO_COPYRIGHT') } }
	h.stores.musicApiSelectedStore.setValue(source); h.stores.musicApiStore.setValue([source])
	const resolver = h.load('src/player/MusicSourceResolver.ts'), facade = h.load('src/helpers/trackPlayerIndex.ts').default
	return { ...h, source, resolver, facade }
}

await check('resolver retains explicit copyright reason instead of throwing away per-source failure', async () => {
	const h = runtime()
	await assert.rejects(h.resolver.resolveSource(song('003testmid0001')), error => {
		assert.equal(error.kind, 'copyright'); assert.equal(error.attempts[0].stage, 'url'); return true
	})
})
await check('classifier accepts only explicit codes/messages, never HTTP/entitlement/uncertain signals or a searched title', () => {
	for (const error of [{ code: 'NO_COPYRIGHT' }, { code: 'COPYRIGHT_RESTRICTED' }, new Error('暂无版权'), '因版权原因无法播放']) {
		assert.equal(classifier.sourceFailureKind(error), 'copyright')
	}
	for (const error of [{ status: 403 }, { code: 404 }, { code: 'VIP_REQUIRED' }, '版权信息查询失败', 'song title 无版权', 'possibly NO_COPYRIGHT']) {
		assert.notEqual(classifier.sourceFailureKind(error), 'copyright')
	}
	assert.notEqual(classifier.resolutionFailure([{ stage: 'match', kind: 'copyright' }]).kind, 'copyright')
})
await check('confirmed copyright advances to next queued song without altering queue or repeat mode', async () => {
	const h = runtime(), first = song('003testmid0001'), next = song('003testmid0002')
	h.source.getMusicUrl = async (_title, _artist, mid) => {
		if (mid === first.id) throw new Error('NO_COPYRIGHT')
		return 'https://audio.test/next.mp3'
	}
	h.facade.addAll([first, next]); const queue = h.facade.getPlayList()
	h.stores.repeatModeStore.setValue('single')
	await h.facade.play(first)
	assert.equal(h.facade.getCurrentMusic().id, next.id)
	assert.equal(h.facade.getCurrentMusic().url, 'https://audio.test/next.mp3')
	assert.equal(h.facade.getPlayList(), queue); assert.equal(h.stores.repeatModeStore.getValue(), 'single')
})
await check('ordinary failures retry then advance without being classified as copyright', async () => {
	for (const failure of ['Network request failed', 'SOURCE_REQUEST_TIMEOUT', 'HTTP 403', 'QQ_MATCH_NOT_FOUND', '是否版权未知', '版权接口超时']) {
		const h = runtime(), first = song('003testmid0001'), next = song('003testmid0002')
		let requests = 0
		h.facade.addAll([first, next]); h.source.getMusicUrl = async (_title, _artist, mid) => {
			requests++
			if (mid === first.id) throw new Error(failure)
			return 'https://audio.test/next.mp3'
		}
		await h.facade.play(first)
		assert.equal(requests, 3, failure)
		assert.equal(h.facade.getCurrentMusic().id, next.id, failure)
		assert.equal(h.stores.playbackFailureStore.getValue(), false)
		assert.notEqual(classifier.sourceFailureKind(new Error(failure)), 'copyright')
	}
})
await check('actual playback status displays a safe localized cause, not a plugin message or signed URL', async () => {
	const h = runtime(); h.source.getMusicUrl = async () => { throw new Error('Network request failed https://audio.test/?secret=fixture-only') }
	await h.facade.play(song('003testmid0001'))
	assert.equal(h.stores.playbackFailureReasonStore.getValue(), 'network')
	const React = { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) }
	const { PlaybackStatus } = loadModule('src/components/PlaybackStatus.tsx', {
		'react-native': { ActivityIndicator: 'Spinner', Pressable: 'Pressable', Text: 'Text', View: 'View' },
		'@rntp/player': { PlaybackState: { Buffering: 'buffering' }, useIsPlaying: () => false, usePlaybackState: () => 'idle' },
		'@/helpers/trackPlayerIndex': h.load('src/helpers/trackPlayerIndex.ts'),
		'@/hooks/useAppTheme': { useThemeColors: () => ({}) },
		'@/locales/playbackStatus': loadModule('src/locales/playbackStatus.ts', { '@/utils/i18n': { nowLanguage: { useValue: () => 'zh' } } }),
	}, { React })
	const text = JSON.stringify(PlaybackStatus())
	assert.match(text, /网络请求失败/); assert(!text.includes('secret=')); assert(!text.includes('audio.test'))
})
await check('a different source network failure prevents treating the whole song as copyright-restricted', async () => {
	const h = runtime(), other = { id: 'other', getMusicUrl: async () => { throw new Error('Network request failed') } }
	h.stores.musicApiStore.setValue([h.source, other])
	await assert.rejects(h.resolver.resolveSource(song('003testmid0001')), error => { assert.notEqual(error.kind, 'copyright'); return true })
})
await check('a working fallback still plays the original song after another source reports copyright', async () => {
	const h = runtime(), first = song('003testmid0001'), other = { id: 'other', getMusicUrl: async () => 'https://audio.test/fallback.mp3' }
	h.stores.musicApiStore.setValue([h.source, other]); h.facade.addAll([first, song('003testmid0002')])
	await h.facade.play(first)
	assert.equal(h.facade.getCurrentMusic().id, first.id)
	assert.equal(h.facade.getCurrentMusic().url, 'https://audio.test/fallback.mp3')
})
await check('copyright and ordinary failures share the same bounded queue traversal', async () => {
	const h = runtime(), songs = ['003testmid0001', '003testmid0002', '003testmid0003'].map(song)
	let requests = 0
	h.source.getMusicUrl = async (_title, _artist, mid) => { requests++; throw new Error(mid === songs[0].id ? 'NO_COPYRIGHT' : 'Network request failed') }
	h.facade.addAll(songs); await h.facade.play(songs[0])
	assert.equal(requests, 5); assert.equal(h.facade.getCurrentMusic().id, songs[2].id)
	assert.equal(h.stores.playbackFailureReasonStore.getValue(), 'network')
})
await check('all-restricted queue is traversed at most once and stays failed without looping', async () => {
	const h = runtime(), songs = ['003testmid0001', '003testmid0002', '003testmid0003'].map(song)
	let requests = 0; h.source.getMusicUrl = async () => { requests++; throw new Error('NO_COPYRIGHT') }
	h.facade.addAll(songs); await h.facade.play(songs[0])
	assert.equal(requests, 3); assert.equal(h.stores.playbackFailureStore.getValue(), true)
	assert.equal(h.stores.trackSourceLoadingStore.getValue(), null)
})
await check('large copyright-only queue stops at twenty attempts, and preload never advances current', async () => {
	const h = runtime(), songs = Array.from({ length: 40 }, (_, i) => song(String(i).padStart(14, '0')))
	let requests = 0; h.source.getMusicUrl = async () => { requests++; throw { code: 'NO_COPYRIGHT' } }
	h.facade.addAll(songs); await h.facade.play(songs[0])
	assert.equal(requests, 20)
	const current = h.facade.getCurrentMusic()
	await assert.rejects(h.resolver.resolveSource(songs[35], { requestType: 'preload' }), error => error.kind === 'copyright')
	assert.equal(h.facade.getCurrentMusic(), current)
})
await check('pause/stop/new selection while a copyright response is pending cannot cause late auto-next', async () => {
	for (const control of ['pause', 'stop', 'selection', 'queue']) {
		const h = runtime(), first = song('003testmid0001'), second = song('003testmid0002'), gate = deferred()
		h.facade.addAll([first, second]); h.source.getMusicUrl = () => gate.promise
		const task = h.facade.play(first); await flush()
		if (control === 'selection') await h.facade.play({ ...second, url: 'https://audio.test/selected.mp3' })
		else if (control === 'queue') h.facade.addAll([song('003testmid0003')])
		else h.facade[control]()
		gate.reject(new Error('NO_COPYRIGHT')); await task
		assert.equal(h.facade.getCurrentMusic().id, control === 'selection' ? second.id : first.id, control)
		if (control === 'pause' || control === 'stop') assert.equal(h.stores.playbackIntentStore.getValue(), control)
	}
})
await fixture.dispose()
finish()
