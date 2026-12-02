import { assert, checks, deferred, flush, loadModule } from './native-services-fixture.mjs'
import { fakeClock } from './request-fixture.mjs'
import CryptoJS from 'crypto-js'

const { check, finish } = checks()
const policy = loadModule('src/helpers/playlistArtworkPolicy.ts', {
	'@/utils/imageUtils': loadModule('src/utils/imageUtils.ts', {}, { URL }),
})
const plain = (value) => JSON.parse(JSON.stringify(value))
const ref = (platform = 'QQ', remoteId = '42') => ({ platform, remoteId, sourceUrl: remoteId })
const song = (id, platform = 'QQ', extra = {}) => ({ id, platform, title: id, artist: 'artist', album: '', artwork: '', duration: 1, ...extra })
const qqPage = (ids, total = ids.length) => ({ code: 0, cdlist: [{ dissname: 'remote', songnum: total, songlist: ids.map((mid) => ({ mid, title: mid })) }] })
const netSong = (id) => ({ id, name: `song ${id}`, ar: [{ name: 'new artist' }], al: { name: 'new album', picUrl: 'https://example.com/new.jpg' }, dt: 123000 })

function fixture(responses = [], initial = []) {
	const clock = fakeClock()
	const calls = []
	const writes = []
	let playlists = initial
	const remote = loadModule('src/helpers/userApi/remotePlaylist.ts', { '../playlistArtworkPolicy': policy, 'expo/fetch': {
		async fetch(url, options) {
			calls.push({ url, options })
			const response = responses.shift()
			if (response instanceof Error) throw response
			if (typeof response === 'function') {
				const result = await response(url, options)
				return { ...result, text: result.text ?? (async () => JSON.stringify(await result.json())) }
			}
			assert.ok(response, `Unexpected request: ${url}`)
			return { ok: true, text: async () => JSON.stringify(response), json: async () => response }
		},
	}, 'crypto-js': CryptoJS }, { ...clock, URL })
	const store = loadModule('src/helpers/remotePlaylistStore.ts', {
		'@/player/PlayerStore': { playListsStore: { getValue: () => playlists, setValue: (value) => { playlists = value } } },
		'@/store/PersistStatus': { set: (key, value) => { assert.equal(key, 'music.playLists'); writes.push(value) } },
		'./userApi/remotePlaylist': remote,
		'./playlistArtworkRecovery': { recoverPlaylistHeadArtwork: async () => {} },
	})
	return { ...remote, ...store, clock, calls, writes, get playlists() { return playlists }, set playlists(value) { playlists = value } }
}

await check('references detect both platforms, disstid, hash URLs and reject mismatched selection', () => {
	const f = fixture()
	assert.equal(f.parseRemotePlaylistReference('https://music.163.com/#/playlist?id=42').platform, 'Netease')
	assert.equal(f.parseRemotePlaylistReference('分享 https://y.qq.com/n/ryqq/playlist/42').remoteId, '42')
	assert.equal(f.parseRemotePlaylistReference('https://y.qq.com/a?disstid=42').remoteId, '42')
	assert.equal(f.parseRemotePlaylistReference('42', 'QQ').remoteId, '42')
	assert.equal(f.parseRemotePlaylistReference('42'), null)
	assert.equal(f.parseRemotePlaylistReference('https://music.163.com/playlist?id=42', 'QQ'), null)
	assert.notEqual(f.remotePlaylistId(ref()), f.remotePlaylistId(ref('Netease')))
})

await check('QQ iOS forwarding retains the original id-parameter import contract', async () => {
	assert.equal(fixture().parseRemotePlaylistReference('https://i2.y.qq.com/n3/other/pages/details/playlist.html?qq_aio_chat_type=2&source=qq&ADTAG=qfshare&id=9791950324&appshare=iphone&hosteuin=sample&appversion=200405')?.remoteId, '9791950324')
	for (const link of [
		'https://i.y.qq.com/n2/m/share/details/taoge.html?platform=11&appshare=iphone&appversion=130000&id=42&ADTAG=qqmusic',
		'https://i.y.qq.com/n2/m/share/taoge.html?appshare=iphone&id=42',
		'https://y.qq.com/n/ryqq/playsquare/42',
		'https://y.qq.com/n/yqq/playsquare/42.html',
		'https://i.y.qq.com/?appshare=iphone&id=42',
	]) {
		const f = fixture([qqPage(['a'])])
		assert.equal(f.parseRemotePlaylistReference(`我分享了一个歌单：${link}`)?.remoteId, '42', link)
		const result = await f.fetchRemotePlaylistFromInput(link)
		assert.equal(result.remoteBinding.remoteId, '42')
		assert.equal(result.songs.length, 1)
	}
	for (const path of ['song', 'songDetail', 'album', 'singer', 'artist']) {
		assert.equal(fixture().parseRemotePlaylistReference(`https://y.qq.com/n/ryqq/${path}?id=42`), null)
	}
})

await check('share text parses the URL alone, not unrelated titles or numeric query parameters', () => {
	const f = fixture()
	assert.equal(f.parseRemotePlaylistReference('网易云用户分享 QQ 歌单 https://y.qq.com/n/ryqq/playlist/42。').remoteId, '42')
	assert.equal(f.parseRemotePlaylistReference('https://y.qq.com/n/yqq/playlist/42.html').remoteId, '42')
	for (const input of ['https://evil.example/?id=42', 'https://music.163.com.evil.example/playlist?id=42',
		'https://evil.example/music.163.com/playlist?id=42', 'https://music.163.com/song?id=42',
		'https://y.qq.com/n/ryqq/songDetail/42', 'https://y.qq.com:8443/playlist/42',
		'https://user:pass@y.qq.com/playlist/42', 'https://music.163.com/playlist?id=42oops']) {
		assert.equal(f.parseRemotePlaylistReference(input, 'QQ'), null, input)
	}
})

const redirect = (location, status = 302) => () => ({ status, ok: false, headers: { get: (name) => name === 'location' ? location : null } })
await check('Netease mobile Chinese share text imports without manually deleting titles or wrappers', async () => {
	for (const input of [
		'分享歌单《夜晚听的歌》 https://music.163.com/playlist?id=42 （来自@网易云音乐）',
		'分享我的歌单：\nhttps://music.163.com/#/playlist?id=42\n来自网易云音乐',
		'分享歌单「我的收藏」：“https://music.163.com/playlist?id=42”',
		'分享歌单『我的收藏』：「https://y.music.163.com/m/playlist?id=42」',
	]) {
		const f = fixture([{ code: 200, playlist: { trackCount: 1, tracks: [netSong(1)] } }])
		assert.equal(f.parseRemotePlaylistReference(input)?.remoteId, '42', input)
		assert.equal((await f.fetchRemotePlaylistFromInput(input)).remoteBinding.remoteId, '42')
	}
	for (const input of [
		'分享歌单《中文歌单》https://163cn.tv/sample（来自@网易云音乐）',
		'分享歌单“中文歌单”：\n“https://163cn.tv/sample”',
	]) {
		const f = fixture([redirect('https://y.music.163.com/m/playlist?id=42'),
			{ code: 200, playlist: { trackCount: 1, tracks: [netSong(1)] } }])
		assert.ok(f.parseRemotePlaylistReference(input), input)
		const result = await f.fetchRemotePlaylistFromInput(input)
		assert.equal(result.remoteBinding.platform, 'Netease')
		assert.equal(result.remoteBinding.remoteId, '42')
		assert.equal(f.calls[0].url, 'https://163cn.tv/sample')
	}
})
for (const [platform, short, target, page] of [
	['QQ', 'https://c6.y.qq.com/base/fcgi-bin/u?__=sample', 'https://i.y.qq.com/n2/m/share/details/taoge.html?id=42', qqPage(['a'])],
	['Netease', 'https://163cn.tv/sample', 'https://y.music.163.com/m/playlist?id=42', { code: 200, playlist: { trackIds: [{ id: 1 }], tracks: [netSong(1)] } }],
]) {
	await check(`${platform} share short URL resolves before importing and retains original source`, async () => {
		const f = fixture([redirect(target), page])
		// importPlayList.handlePreview performs this synchronous gate before the async helper.
		const parsed = f.parseRemotePlaylistReference(`分享歌单 ${short}`, platform)
		assert.ok(parsed)
		assert.equal(parsed.platform, platform)
		assert.equal(parsed.remoteId, undefined)
		const result = await f.fetchRemotePlaylistFromInput(`分享歌单 ${short} （来自音乐）`, platform)
		assert.equal(result.id, `remote:${platform}:42`)
		assert.equal(result.remoteBinding.sourceUrl, short)
		assert.equal(f.calls[0].options.redirect, 'manual')
		assert.equal(f.clock.pending, 0)
	})
}

await check('relative redirects resolve against the current official URL', async () => {
	const f = fixture([redirect('/n/ryqq/playlist/42'), qqPage(['a'])])
	assert.equal((await f.fetchRemotePlaylistFromInput('https://c6.y.qq.com/base/fcgi-bin/u?__=sample')).remoteBinding.remoteId, '42')
})

for (const target of ['https://evil.example/playlist?id=42', 'https://y.qq.com.evil.example/playlist/42',
	'https://music.163.com/playlist?id=42', 'file:///playlist/42', 'https://user:pass@y.qq.com/playlist/42',
	'https://y.qq.com/song?id=42']) {
	await check(`unsafe or non-playlist short-link target is rejected: ${target}`, async () => {
		const f = fixture([redirect(target)])
		await assert.rejects(f.fetchRemotePlaylistFromInput('https://c6.y.qq.com/base/fcgi-bin/u?__=sample', 'QQ'))
		assert.equal(f.calls.length, 1)
		assert.equal(f.clock.pending, 0)
	})
}

await check('short link mismatch makes no request, and loops, absent location, HTTP and automatic redirects fail closed', async () => {
	const short = 'https://163cn.tv/sample'
	const mismatch = fixture()
	await assert.rejects(mismatch.fetchRemotePlaylistFromInput(short, 'QQ'))
	assert.equal(mismatch.calls.length, 0)
	for (const responses of [[redirect(null)],
		[() => ({ status: 404, ok: false })], [() => ({ ok: true, redirected: true, url: 'https://evil.example/' })]]) {
		const f = fixture(responses)
		await assert.rejects(f.fetchRemotePlaylistFromInput(short))
		assert.ok(f.calls.length <= 6)
		assert.equal(f.clock.pending, 0)
	}
})

await check('short links stop after five redirects even when every host is official', async () => {
	const f = fixture(Array.from({ length: 6 }, (_, i) => redirect(`/base/fcgi-bin/u?__=hop${i}`)))
	await assert.rejects(f.fetchRemotePlaylistFromInput('https://c6.y.qq.com/base/fcgi-bin/u?__=sample'), /超过 5 次/)
	assert.equal(f.calls.length, 6)
	assert.equal(f.clock.pending, 0)
})

await check('short-link request aborts on timeout', async () => {
	const f = fixture([(_url, { signal }) => new Promise((_resolve, reject) => {
		signal.addEventListener('abort', () => reject(new Error('aborted')))
	})])
	const pending = assert.rejects(f.fetchRemotePlaylistFromInput('https://163cn.tv/sample'), /aborted/)
	f.clock.advance(20000)
	await pending
	assert.equal(f.clock.pending, 0)
})

await check('short-link redirects share a single timeout rather than resetting it per hop', async () => {
	let f
	f = fixture([() => {
		f.clock.advance(10000)
		return redirect('/next')()
	}, (_url, { signal }) => new Promise((_resolve, reject) => {
		signal.addEventListener('abort', () => reject(new Error('aborted')))
	})])
	const pending = assert.rejects(f.fetchRemotePlaylistFromInput('https://163cn.tv/sample'), /aborted/)
	await flush()
	assert.equal(f.calls.length, 2)
	f.clock.advance(10000)
	await pending
	assert.equal(f.clock.pending, 0)
})

await check('Netease full trackIds prove completeness when trackCount is absent, including empty lists', async () => {
	for (const ids of [[], [1, 2]]) {
		const f = fixture([{ code: 200, playlist: { trackIds: ids.map((id) => ({ id })), tracks: [] } },
			{ code: 200, songs: ids.map(netSong) }])
		assert.deepEqual(plain((await f.fetchRemotePlaylist(ref('Netease'))).songs.map((item) => Number(item.id))), ids)
	}
})

await check('QQ rejects a page whose declared offset or page size disagrees', async () => {
	for (const extra of [{ song_begin: 1 }, { cur_song_num: 2 }]) {
		const page = qqPage(['a'])
		Object.assign(page.cdlist[0], extra)
		const f = fixture([page])
		await assert.rejects(f.fetchRemotePlaylist(ref()))
	}
})

for (const [name, playlist] of [
	['real 1501-count / 1500-ID truncation', { trackCount: 1501, trackIds: Array.from({ length: 1500 }, (_, i) => ({ id: i + 1 })), tracks: [] }],
	['countless duplicate IDs', { trackIds: [{ id: 1 }, { id: 1 }], tracks: [netSong(1)] }],
	['countless invalid IDs', { trackIds: [{ id: 'bad' }], tracks: [] }],
	['null total', { trackCount: null, trackIds: [], tracks: [] }],
]) {
	await check(`Netease ${name} preserves the original stored playlist`, async () => {
		const original = { id: 'remote:Netease:42', platform: 'Netease', songs: [song('old')], remoteBinding: ref('Netease') }
		const f = fixture([{ code: 200, playlist }], [original])
		await assert.rejects(f.refreshRemotePlaylist(original.id))
		assert.equal(f.writes.length, 0)
		assert.equal(f.playlists[0], original)
	})
}

await check('QQ consumes all pages using the actual offset and both song formats', async () => {
	const f = fixture([qqPage(['a', 'b'], 3), { code: 0, cdlist: [{ songnum: 3, songlist: [{ songmid: 'c', songname: 'old', albumname: 'album', interval: 15 }] }] }])
	const result = await f.fetchRemotePlaylist(ref())
	assert.deepEqual(plain(result.songs.map((item) => item.id)), ['a', 'b', 'c'])
	assert.match(f.calls[1].url, /song_begin=2&song_num=100/)
	assert.equal(result.songs[2].album, 'album')
	assert.equal(result.id, 'remote:QQ:42')
	assert.equal(f.clock.pending, 0)
})

const inventoryPage = (ids, offset, consumed, details) => ({ code: 0, cdlist: [{
	disstid: '42', songnum: ids.length, total_song_num: ids.length, songids: ids.join(','),
	song_begin: offset, cur_song_num: consumed,
	songlist: details.map(id => ({ id: Number(id), mid: `mid${id}`, title: `song ${id}` })),
}] })

await check('QQ slot pagination preserves all 335 inventory IDs including an explicit unavailable detail', async () => {
	const ids = Array.from({ length: 335 }, (_, i) => String(i + 1))
	const f = fixture([0, 100, 200, 300].map(offset => inventoryPage(ids, offset, Math.min(100, ids.length - offset),
		ids.slice(offset, offset + 100).filter(id => id !== '261').reverse())))
	const result = await f.fetchRemotePlaylist(ref())
	assert.equal(result.songs.length, 335)
	assert.equal(new Set(result.songs.map(item => item.id)).size, 335)
	assert.deepEqual(plain(result.songs.map(item => item.id)), ids.map(id => id === '261' ? 'unavailable:261' : `mid${id}`))
	assert.deepEqual(plain(result.qqCompleteness), { total: 335, available: 334, unavailableSongIds: ['261'] })
	assert.match(result.songs[260].title, /不可用.*261/)
	assert.equal(result.songs[260].songmid, undefined)
	assert.equal(result.songs[260].url, 'Unknown')
	assert.match(f.calls[3].url, /song_begin=300&/)
	assert.equal(result.remoteBinding.remoteSongKeys.length, 335)
})

await check('QQ v8 fallback is limited to initial API rejection and retains the same ID and completeness checks', async () => {
	const page = inventoryPage(['1', '2'], 0, 2, ['1', '2'])
	const f = fixture([{ code: 100 }, { code: 0, data: { cdlist: page.cdlist } }])
	const result = await f.fetchRemotePlaylist(ref())
	assert.match(f.calls[1].url, /\/v8\/fcg-bin\/fcg_v8_playlist_cp.fcg\?newsong=1&id=42&/)
	assert.equal(result.songs.length, 2)
	assert.deepEqual(plain(result.qqCompleteness), { total: 2, available: 2, unavailableSongIds: [] })
	const g = fixture([inventoryPage(['1', '2'], 0, 1, ['1']), { code: 100 }])
	await assert.rejects(g.fetchRemotePlaylist(ref()), /接口错误/)
	assert.equal(g.calls.length, 2)
})

await check('QQ rejected primary plus truncated v8 response cannot write over stored songs', async () => {
	const original = { id: '42', platform: 'QQ', songs: [song('old')] }
	const f = fixture([{ code: 100 }, qqPage(['a'], 2), qqPage([], 2)], [original])
	await assert.rejects(f.refreshRemotePlaylist('42'), /分页不完整/)
	assert.equal(f.writes.length, 0)
	assert.equal(f.playlists[0], original)
	assert.match(f.calls[2].url, /\/v8\/.*song_begin=1&/)
})

for (const [name, change] of [
	['truncated inventory', p => { p.songids = '1' }],
	['duplicate inventory', p => { p.songids = '1,1' }],
	['wrong playlist', p => { p.disstid = '43' }],
	['conflicting counts', p => { p.songnum = 3 }],
	['duplicate detail IDs', p => { p.songlist[1] = p.songlist[0] }],
	['duplicate mids', p => { p.songlist[1].mid = p.songlist[0].mid }],
	['foreign detail ID', p => { p.songlist[0].id = 3 }],
	['missing mid', p => { delete p.songlist[0].mid }],
	['wrong offset', p => { p.song_begin = 1 }],
	['oversized page', p => { p.cur_song_num = 3 }],
]) {
	await check(`QQ inventory ${name} cannot overwrite stored songs`, async () => {
		const page = inventoryPage(['1', '2'], 0, 2, ['1', '2'])
		change(page.cdlist[0])
		const original = { id: '42', platform: 'QQ', songs: [song('old')] }
		const f = fixture([page], [original])
		await assert.rejects(f.refreshRemotePlaylist('42'))
		assert.equal(f.writes.length, 0)
		assert.equal(f.playlists[0], original)
	})
}

await check('QQ rejects inventory changes even when total is unchanged', async () => {
	const f = fixture([inventoryPage(['1', '2'], 0, 1, ['1']), inventoryPage(['1', '3'], 1, 1, ['3'])])
	await assert.rejects(f.fetchRemotePlaylist(ref()), /发生变化/)
})

await check('QQ inventory cannot disappear between pages or advance without consuming slots', async () => {
	for (const next of [
		{ ...inventoryPage(['1', '2'], 1, 1, ['2']).cdlist[0], songids: undefined },
		inventoryPage(['1', '2'], 1, 0, []).cdlist[0],
	]) {
		const f = fixture([inventoryPage(['1', '2'], 0, 1, ['1']), { code: 0, cdlist: [next] }])
		await assert.rejects(f.fetchRemotePlaylist(ref()))
		assert.equal(f.clock.pending, 0)
	}
})

for (const [name, pages] of [
	['missing page', [qqPage(['a'], 2), { code: 0 }]],
	['empty page', [qqPage(['a'], 2), qqPage([], 2)]],
	['repeated page', [qqPage(['a'], 2), qqPage(['a'], 2)]],
	['changed count', [qqPage(['a'], 2), qqPage(['b'], 3)]],
	['missing count', [{ code: 0, cdlist: [{ songlist: [] }] }]],
	['API error', [{ code: 100, cdlist: [] }]],
	['transport error', [new Error('offline')]],
]) {
	await check(`QQ ${name} cannot write over stored songs`, async () => {
		const original = { id: '42', platform: 'QQ', songs: [song('old')] }
		const f = fixture(pages, [original])
		await assert.rejects(f.refreshRemotePlaylist('42'))
		assert.equal(f.writes.length, 0)
		assert.equal(f.playlists[0], original)
		assert.equal(f.clock.pending, 0)
	})
}

await check('HTTP failure and invalid JSON clear request timers', async () => {
	for (const response of [
		() => ({ ok: false, status: 503 }),
		() => ({ ok: true, json: async () => { throw new Error('invalid JSON') } }),
	]) {
		const f = fixture([response])
		await assert.rejects(f.fetchRemotePlaylist(ref()))
		assert.equal(f.clock.pending, 0)
	}
})

await check('request timeout aborts and releases the timer', async () => {
	const f = fixture([(_url, { signal }) => new Promise((_resolve, reject) => {
		signal.addEventListener('abort', () => reject(new Error('aborted')))
	})])
	const pending = f.fetchRemotePlaylist(ref())
	const rejected = assert.rejects(pending, /aborted/)
	f.clock.advance(20000)
	await rejected
	assert.equal(f.clock.pending, 0)
})

await check('Netease fills missing IDs anywhere, reorders by full trackIds, and normalizes old/new fields', async () => {
	const f = fixture([
		{ code: 200, result: { name: 'old playlist', trackCount: 3, trackIds: [{ id: 1 }, { id: 2 }, { id: 3 }], tracks: [netSong(3), netSong(1)] } },
		{ code: 200, songs: [{ id: 2, name: 'old song', artists: [{ name: 'old artist' }], album: { name: 'old album', picUrl: 'https://example.com/old.jpg' }, duration: 45000 }] },
	])
	const result = await f.fetchRemotePlaylist(ref('Netease'))
	assert.deepEqual(plain(result.songs.map((item) => item.id)), ['1', '2', '3'])
	assert.match(decodeURIComponent(f.calls[1].url), /ids=\[2\]/)
	assert.equal(result.songs[1].artist, 'old artist')
	assert.equal(result.songs[1].album, 'old album')
	assert.equal(result.songs[1].artwork, 'https://example.com/old.jpg')
	assert.equal(result.songs[1].duration, 45)
	assert.equal(result.songs[0].duration, 123)
})

await check('Netease batches a full ID list without depending on initial track order', async () => {
	const ids = Array.from({ length: 402 }, (_, index) => index + 1)
	const f = fixture([
		{ code: 200, playlist: { trackCount: ids.length, trackIds: ids.map((id) => ({ id })), tracks: [netSong(402)] } },
		...Array.from({ length: 3 }, (_, index) => ({ code: 200, songs: ids.slice(index * 200, Math.min(index * 200 + 200, 401)).reverse().map(netSong) })),
	])
	const result = await f.fetchRemotePlaylist(ref('Netease'))
	assert.equal(result.songs.length, 402)
	assert.deepEqual(plain(result.songs.map((item) => Number(item.id))), ids)
	assert.equal(f.calls.length, 4)
})

await check('shared 2588-song playlist fetches in three bounded lanes with ordered progress and no writes before confirm', async () => {
	const ids = Array.from({ length: 2588 }, (_, i) => i + 1)
	let active = 0, maximum = 0
	const batch = async url => {
		maximum = Math.max(maximum, ++active)
		await flush()
		active--
		const requested = JSON.parse(new URL(url).searchParams.get('ids'))
		assert(requested.length <= 200)
		return { ok: true, json: async () => ({ code: 200, songs: requested.reverse().map(netSong) }) }
	}
	const f = fixture([redirect('https://music.163.com/m/playlist?id=8933683788&userid=83595504'),
		{ code: 200, playlist: { name: '全部收藏', trackCount: 2588, trackIds: ids.map(id => ({ id })), tracks: ids.slice(0, 10).map(netSong) } },
		...Array(13).fill(batch)])
	const progress = []
	const result = await f.fetchRemotePlaylistFromInput('分享共享歌单: 全部收藏 https://163cn.tv/bkpR4pxP (@网易云音乐)', undefined,
		{ onProgress: value => progress.push(value) })
	assert.equal(maximum, 3)
	assert.deepEqual(plain(result.songs.map(song => Number(song.id))), ids)
	assert(progress.length > 2)
	assert.equal(progress.at(-1).loaded, 2588)
	assert.equal(progress.at(-1).total, 2588)
	assert(progress.every((value, i) => i === 0 || value.loaded >= progress[i - 1].loaded))
	assert.equal(f.writes.length, 0)
})

await check('a transient detail batch retries once; unavailable IDs remain explicit rather than losing playlist order', async () => {
	const f = fixture([{ code: 200, playlist: { trackCount: 3, trackIds: [1, 2, 3].map(id => ({ id })), tracks: [netSong(1)] } },
		new Error('offline'), { code: 200, songs: [netSong(3)] }])
	const result = await f.fetchRemotePlaylist(ref('Netease'))
	assert.equal(f.calls.length, 3)
	assert.deepEqual(plain(result.songs.map(song => song.id)), ['1', '2', '3'])
	assert.equal(result.songs[1].unavailable, true)
	assert.equal(result.neteaseCompleteness.available, 2)
	assert.deepEqual(plain(result.neteaseCompleteness.unavailableSongIds), ['2'])
})

await check('cancelled import aborts outstanding requests and never starts remaining batches or saves a preview', async () => {
	const controller = new AbortController()
	const ids = Array.from({ length: 1000 }, (_, i) => ({ id: i + 1 }))
	const pending = (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
	const f = fixture([{ code: 200, playlist: { trackCount: 1000, trackIds: ids, tracks: [] } }, ...Array(5).fill(pending)])
	const task = f.fetchRemotePlaylist(ref('Netease'), { signal: controller.signal })
	await flush()
	controller.abort()
	await assert.rejects(task, /取消|aborted/)
	assert(f.calls.length <= 4)
	assert.equal(f.writes.length, 0)
	assert.equal(f.clock.pending, 0)
})

await check('Netease import uses the latest HTTPS playlist cover in both artwork fields', async () => {
	const cover = 'https://p1.music.126.net/0SUEG8yDACfx0Bw2MYFv4Q==/109951170048519512.jpg'
	const f = fixture([{ code: 200, playlist: { trackCount: 1, tracks: [netSong(1)],
		coverImgUrl: cover.replace('https:', 'http:'), coverImgId_str: '109951165456044457',
		coverImg: { url: 'https://example.com/older.jpg' } } }])
	const result = f.importRemotePlaylist(await f.fetchRemotePlaylist(ref('Netease')))
	assert.equal(result.artwork, cover)
	assert.equal(result.coverImg, cover)
	assert.equal(f.writes[0][0].coverImg, cover)
})

await check('refresh replaces custom and stale coverImg with the newest remote cover and clears customCover', async () => {
	const original = { id: 'remote:Netease:42', platform: 'Netease', songs: [], remoteBinding: ref('Netease'),
		artwork: 'file:///custom.jpg', coverImg: 'file:///custom.jpg', customCover: true }
	const cover = 'https://example.com/latest.jpg'
	const f = fixture([{ code: 200, playlist: { trackCount: 0, tracks: [], coverImgUrl: cover } }], [original])
	const result = await f.refreshRemotePlaylist(original.id)
	assert.equal(result.artwork, cover)
	assert.equal(result.coverImg, cover)
	assert.ok(!result.customCover)
	assert.equal(f.playlists[0], result)
	assert.equal(f.writes[0][0], result)
})

await check('Netease cover IDs retain exact digits from string aliases and raw JSON numbers', async () => {
	const cover = 'https://p1.music.126.net/0SUEG8yDACfx0Bw2MYFv4Q==/109951170048519512.jpg'
	for (const fields of [
		'"coverImgId":109951170048519512',
		'"coverImgId":109951170048519520,"coverImgId_str":"109951170048519512"',
		'"coverImgId":"109951170048519512"',
	]) {
		const f = fixture([() => ({ ok: true,
			text: async () => `{"code":200,"playlist":{"trackCount":0,"tracks":[],${fields},"description":${JSON.stringify('escaped "coverImgId":109951170048519513')}}}`,
			json: async () => JSON.parse(`{"code":200,"playlist":{"trackCount":0,"tracks":[],${fields}}}`),
		})])
		const result = await f.fetchRemotePlaylist(ref('Netease'))
		assert.equal(result.artwork, cover)
		assert.equal(result.coverImg, cover)
		assert.equal(result.description, 'escaped "coverImgId":109951170048519513')
	}
})

await check('Netease cover fallback uses valid URL aliases then ID then first ordered song album', async () => {
	for (const [fields, expected] of [
		[{ coverImgUrl: 'javascript:invalid', coverImg: { url: '//example.com/cover.jpg' } }, 'https://example.com/cover.jpg'],
		[{ coverImgUrl: {}, picUrl: 'http://example.com/pic.jpg' }, 'https://example.com/pic.jpg'],
		[{ coverImgId_str: '109951170048519512' }, 'https://p1.music.126.net/0SUEG8yDACfx0Bw2MYFv4Q==/109951170048519512.jpg'],
		[{}, 'https://example.com/first.jpg'],
	]) {
		const f = fixture([{ code: 200, playlist: { ...fields, trackCount: 2, trackIds: [{ id: 1 }, { id: 2 }], tracks: [netSong(2)] } },
			{ code: 200, songs: [{ ...netSong(1), al: { picUrl: 'http://example.com/first.jpg' } }] }])
		const result = await f.fetchRemotePlaylist(ref('Netease'))
		assert.equal(result.artwork, expected)
		assert.equal(result.coverImg, expected)
	}
	const f = fixture()
	assert.equal(f.normalizeNeteaseSong({ ...netSong(1), al: {}, album: { picUrl: 'http://example.com/legacy.jpg' } }).artwork, 'https://example.com/legacy.jpg')
	assert.equal(f.normalizeNeteaseSong({ ...netSong(1), al: { pic_str: '109951170048519512' } }).artwork,
		'https://p1.music.126.net/0SUEG8yDACfx0Bw2MYFv4Q==/109951170048519512.jpg')
})

await check('raw album picId survives JSON parsing and provides the missing playlist cover', async () => {
	const raw = '{"code":200,"playlist":{"trackCount":1,"tracks":[{"id":1,"name":"song","album":{"picId":109951170048519512}}]}}'
	const f = fixture([() => ({ ok: true, text: async () => raw })])
	const result = await f.fetchRemotePlaylist(ref('Netease'))
	assert.equal(result.artwork, 'https://p1.music.126.net/0SUEG8yDACfx0Bw2MYFv4Q==/109951170048519512.jpg')
	assert.equal(result.songs[0].artwork, result.artwork)
	assert.equal(result.coverImg, result.artwork)
})

await check('reimport replaces stale coverImg, explicit override applies once, next refresh takes remote cover', async () => {
	const page = cover => ({ code: 200, playlist: { trackCount: 0, tracks: [], coverImgUrl: cover } })
	const f = fixture([page('https://example.com/one.jpg'), page('https://example.com/two.jpg'), page('https://example.com/three.jpg')])
	const first = await f.fetchRemotePlaylist(ref('Netease'))
	f.importRemotePlaylist(first, 'update', { artwork: 'file:///custom.jpg' })
	const updated = f.importRemotePlaylist(await f.fetchRemotePlaylist(ref('Netease')))
	assert.equal(updated.artwork, 'https://example.com/two.jpg')
	assert.equal(updated.coverImg, updated.artwork)
	assert.ok(!updated.customCover)
	const overridden = f.importRemotePlaylist(first, 'update', { artwork: 'file:///second-custom.jpg' })
	assert.equal(overridden.coverImg, 'file:///second-custom.jpg')
	assert.equal(overridden.customCover, true)
	const refreshed = await f.refreshRemotePlaylist(first.id)
	assert.equal(refreshed.artwork, 'https://example.com/three.jpg')
	assert.equal(refreshed.coverImg, refreshed.artwork)
	assert.ok(!refreshed.customCover)
	assert.equal(f.playlists.length, 1)
})

await check('no valid new cover preserves existing artwork visibly and does not hash rounded numeric IDs', async () => {
	for (const fields of [{ coverImg: 'file:///old.jpg', artwork: 'https://example.com/stale.jpg' },
		{ artwork: 'https://example.com/old.jpg' }]) {
		const original = { id: 'remote:Netease:42', songs: [], remoteBinding: ref('Netease'), customCover: true, ...fields }
		const f = fixture([{ code: 200, playlist: { trackCount: 0, tracks: [], coverImgUrl: 'invalid', coverImgId: 0 } }], [original])
		const result = await f.refreshRemotePlaylist(original.id)
		assert.equal(result.artwork, fields.coverImg || fields.artwork)
		assert.equal(result.coverImg, result.artwork)
		assert.ok(!result.customCover)
	}
	assert.equal(fixture().normalizeNeteaseSong({ ...netSong(1), al: { pic: 109951170048519520 } }).artwork, '')
})

await check('2000-song Netease import batches details and keeps the remote cover ahead of song artwork', async () => {
	const ids = Array.from({ length: 2000 }, (_, i) => i + 1)
	const f = fixture([{ code: 200, playlist: { trackCount: 2000, trackIds: ids.map(id => ({ id })), tracks: [],
		coverImgUrl: 'https://example.com/playlist.jpg' } },
		...Array.from({ length: 10 }, (_, i) => ({ code: 200, songs: ids.slice(i * 200, i * 200 + 200).reverse().map(netSong) }))])
	const result = f.importRemotePlaylist(await f.fetchRemotePlaylist(ref('Netease')))
	assert.deepEqual(plain(result.songs.map(item => Number(item.id))), ids)
	assert.equal(f.calls.length, 11)
	assert.equal(result.artwork, 'https://example.com/playlist.jpg')
	assert.equal(result.coverImg, result.artwork)
	assert.ok(result.songs.every(item => item.artwork.startsWith('https://')))
})

for (const [name, playlist, details = []] of [
	['truncated ID list', { trackCount: 2, trackIds: [{ id: 1 }], tracks: [netSong(1)] }],
	['wrong detail IDs', { trackCount: 2, trackIds: [{ id: 1 }, { id: 2 }], tracks: [netSong(1)] }, [{ code: 200, songs: [netSong(3)] }]],
	['missing songs field', { trackCount: 1, trackIds: [{ id: 1 }], tracks: [] }, [{ code: 200 }]],
	['duplicate IDs', { trackCount: 2, trackIds: [{ id: 1 }, { id: 1 }], tracks: [] }],
	['legacy truncated tracks', { trackCount: 2, tracks: [netSong(1)] }],
	['missing total', { tracks: [netSong(1)] }],
	['missing arrays on empty response', { trackCount: 0 }],
]) {
	await check(`Netease ${name} cannot overwrite a stored playlist`, async () => {
		const original = { id: 'remote:Netease:42', platform: 'Netease', songs: [song('old')], remoteBinding: ref('Netease') }
		const f = fixture([{ code: 200, playlist }, ...details], [original])
		await assert.rejects(f.refreshRemotePlaylist(original.id))
		assert.equal(f.writes.length, 0)
		assert.equal(f.playlists[0], original)
	})
}

await check('verified empty playlists are accepted, rather than confused with failed requests', async () => {
	const f = fixture([qqPage([]), { code: 200, playlist: { trackCount: 0, tracks: [], trackIds: [] } }])
	assert.equal((await f.fetchRemotePlaylist(ref())).songs.length, 0)
	assert.equal((await f.fetchRemotePlaylist(ref('Netease'))).songs.length, 0)
})

for (const binding of [undefined, ref()]) {
	await check(`first QQ refresh without a snapshot preserves unmarked additions (${binding ? 'bound' : 'legacy numeric ID'})`, async () => {
		const original = { id: '42', platform: 'QQ', remoteBinding: binding,
			songs: [song('remote'), song('manual'), song('manual', 'Netease')] }
		const f = fixture([qqPage(['remote', 'new']), qqPage(['new']), qqPage([])], [original])
		const first = await f.refreshRemotePlaylist('42')
		assert.equal(first.id, 'remote:QQ:42')
		assert.deepEqual(plain(first.songs.map((item) => f.songKey(item))), ['QQ:remote', 'QQ:new', 'QQ:manual', 'Netease:manual'])
		assert.deepEqual(plain(first.remoteBinding.remoteSongKeys), ['QQ:remote', 'QQ:new'])
		assert.deepEqual(plain(first.songs.map((item) => item.localAdded ?? false)), [false, false, true, true])
		assert.deepEqual(plain(f.writes[0]), plain([first]))
		assert.equal(original.songs[1].localAdded, undefined)
		const second = await f.refreshRemotePlaylist(first.id)
		assert.deepEqual(plain(second.songs.map((item) => f.songKey(item))), ['QQ:new', 'QQ:manual', 'Netease:manual'])
		assert.deepEqual(plain(second.remoteBinding.remoteSongKeys), ['QQ:new'])
		const third = await f.refreshRemotePlaylist(second.id)
		assert.deepEqual(plain(third.songs.map((item) => f.songKey(item))), ['QQ:manual', 'Netease:manual'])
		assert.deepEqual(plain(third.remoteBinding.remoteSongKeys), [])
		assert.equal(f.writes.length, 3)
	})
}

await check('an explicit empty remote snapshot is not treated as an unknown legacy snapshot', async () => {
	const original = { id: '42', platform: 'QQ', remoteBinding: { ...ref(), remoteSongKeys: [] }, songs: [song('manual')] }
	const f = fixture([qqPage(['remote']), qqPage([])], [original])
	const first = await f.refreshRemotePlaylist('42')
	assert.equal(first.songs.find((item) => item.id === 'manual').localAdded, true)
	assert.equal(first.songs.find((item) => item.id === 'remote').localAdded, undefined)
	const second = await f.refreshRemotePlaylist(first.id)
	assert.deepEqual(plain(second.songs.map((item) => item.id)), ['manual'])
})

await check('bound QQ refresh preserves explicit local songs and custom fields, without cross-platform collision', async () => {
	const original = { id: '42', platform: 'QQ', title: 'mine', name: 'mine', artwork: 'mine.jpg', coverImg: 'cover.jpg', customName: true, customCover: true,
		remoteBinding: { ...ref(), remoteSongKeys: ['QQ:old'] },
		songs: [song('old'), song('local', 'QQ', { localAdded: true })] }
	const net = { id: 'remote:Netease:42', platform: 'Netease', remoteBinding: ref('Netease'), songs: [] }
	const f = fixture([qqPage(['new'])], [original, net])
	const result = await f.refreshRemotePlaylist('42')
	assert.equal(result.id, 'remote:QQ:42')
	assert.equal(result.remoteBinding.remoteId, '42')
	assert.deepEqual(plain(result.songs.map((item) => item.id)), ['new', 'local'])
	assert.equal(result.title, 'mine')
	assert.equal(result.coverImg, 'cover.jpg')
	assert.equal(f.playlists[1], net)
	assert.equal(f.writes.length, 1)
})

await check('refresh preserves in-flight local additions, coalesces requests, and does not resurrect deletions', async () => {
	const response = deferred()
	const original = { id: '42', platform: 'QQ', songs: [song('old')], remoteBinding: { ...ref(), remoteSongKeys: ['QQ:old'] } }
	const f = fixture([() => response.promise], [original])
	const pending = f.refreshRemotePlaylist('42')
	assert.equal(f.refreshRemotePlaylist('42'), pending)
	f.playlists = [{ ...original, songs: [...original.songs, song('extra', 'Netease')] }]
	response.resolve({ ok: true, json: async () => qqPage(['new']) })
	const result = await pending
	assert.deepEqual(plain(result.songs.map((item) => item.id)), ['new', 'extra'])
	assert.equal(result.songs[1].localAdded, true)
	const deletion = deferred()
	const g = fixture([() => deletion.promise], [original])
	const deleted = g.refreshRemotePlaylist('42')
	g.playlists = []
	deletion.resolve({ ok: true, json: async () => qqPage(['new']) })
	await assert.rejects(deleted, /已被删除/)
	assert.equal(g.writes.length, 0)
})

await check('reimport updates, copy is independent, merge keeps old songs, custom overrides persist', async () => {
	const f = fixture([qqPage(['a']), qqPage(['b']), qqPage(['c'])])
	const first = await f.fetchRemotePlaylist(ref())
	f.importRemotePlaylist(first, 'update', { name: 'custom', artwork: 'custom.jpg' })
	const second = await f.fetchRemotePlaylist(ref())
	const updated = f.importRemotePlaylist(second)
	assert.equal(f.playlists.length, 1)
	assert.equal(updated.name, 'custom')
	assert.equal(updated.artwork, 'custom.jpg')
	assert.equal(updated.customName, true)
	assert.deepEqual(plain(updated.songs.map((item) => item.id)), ['b'])
	const copy = f.importRemotePlaylist(second, 'copy')
	assert.notEqual(copy.id, second.id)
	assert.equal(copy.remoteBinding, undefined)
	const merged = f.importRemotePlaylist(await f.fetchRemotePlaylist(ref()), 'merge')
	assert.deepEqual(plain(merged.songs.map((item) => item.id)), ['c', 'b'])
	assert.equal(merged.songs[1].localAdded, true)
	assert.equal(f.playlists.length, 2)
})

await check('localAdded survives temporarily appearing in the remote snapshot', async () => {
	const f = fixture([qqPage(['a']), qqPage([])])
	const first = await f.fetchRemotePlaylist(ref())
	const existing = { ...first, songs: [song('a', 'QQ', { localAdded: true })] }
	const merged = f.mergeRemotePlaylist(existing, first)
	const empty = await f.fetchRemotePlaylist(ref())
	assert.equal(f.mergeRemotePlaylist(merged, empty).songs[0].id, 'a')
})

await check('importing identical remote IDs on different platforms creates separate local playlists', async () => {
	const f = fixture([qqPage(['a']), { code: 200, playlist: { trackCount: 1, trackIds: [{ id: 1 }], tracks: [netSong(1)] } }])
	f.importRemotePlaylist(await f.fetchRemotePlaylist(ref()))
	f.importRemotePlaylist(await f.fetchRemotePlaylist(ref('Netease')))
	assert.deepEqual(plain(f.playlists.map((item) => item.id)), ['remote:QQ:42', 'remote:Netease:42'])
})

await check('failed refresh can be retried and migrates a previously saved numeric binding', async () => {
	const original = { id: '42', platform: 'QQ', songs: [], remoteBinding: ref() }
	const f = fixture([new Error('offline'), qqPage(['a'])], [original])
	await assert.rejects(f.refreshRemotePlaylist('42'))
	const result = await f.refreshRemotePlaylist('42')
	assert.equal(result.id, 'remote:QQ:42')
	assert.equal(f.writes.length, 1)
})

await check('an unrelated local ID collision fails without modifying either stored playlist', async () => {
	const original = { id: '42', platform: 'QQ', songs: [] }
	const unrelated = { id: 'remote:QQ:42', platform: 'local', songs: [song('local')] }
	const f = fixture([qqPage(['a'])], [original, unrelated])
	await assert.rejects(f.refreshRemotePlaylist('42'), /ID/)
	assert.equal(f.writes.length, 0)
	assert.equal(f.playlists[0], original)
	assert.equal(f.playlists[1], unrelated)
})

function rowFixture(onRefresh) {
	const clock = fakeClock()
	const states = []
	const refs = []
	const effects = []
	const alerts = []
	const menus = []
	let stateIndex = 0
	let refIndex = 0
	let effectIndex = 0
	let opened = 0
	const react = {
		createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
		useMemo: (callback) => callback(),
		useState: (initial) => {
			const index = stateIndex++
			if (!(index in states)) states[index] = initial
			return [states[index], (value) => { states[index] = value }]
		},
		useRef: (initial) => {
			const index = refIndex++
			return refs[index] ??= { current: initial }
		},
		useEffect: (callback) => {
			const index = effectIndex++
			if (!(index in effects)) effects[index] = { callback }
		},
	}
	const { PlaylistListItem } = loadModule('src/components/PlaylistListItem.tsx', {
		react,
		'@/hooks/useAppTheme': { useThemeColors: () => ({ primary: 'blue', error: 'red' }) },
		'@/styles': { useDefaultStyles: () => ({ text: {} }) },
		'@expo/vector-icons': { Ionicons: 'Icon' },
		'expo-image': { Image: 'Image' },
		'@/helpers/userApi/remotePlaylist': { getPlaylistReference: () => ref() },
		'@/hooks/usePlaylistArtwork': { usePlaylistArtwork: () => ({ source: { uri: 'asset://default' }, onError() {} }) },
		'react-native': { ActivityIndicator: 'Spinner', Text: 'Text', TouchableHighlight: 'Row', TouchableOpacity: 'Button', View: 'View',
			StyleSheet: { create: (value) => value }, Alert: { alert: (...args) => alerts.push(args) } },
	}, { ...clock, React: react, Error })
	function render() {
		stateIndex = refIndex = effectIndex = 0
		const tree = PlaylistListItem({ playlist: { id: '42', platform: 'QQ' }, onRefresh,
			onPress: () => opened++, onMore: (_playlist, refresh) => menus.push(refresh) })
		for (const effect of effects) if (!effect.ran) {
			effect.ran = true
			effect.cleanup = effect.callback()
		}
		return tree
	}
	function all(node, type) {
		if (!node || typeof node !== 'object') return []
		return [...(node.type === type ? [node] : []), ...(node.props?.children ?? []).flat(Infinity).flatMap((child) => all(child, type))]
	}
	return { render, all, clock, alerts, menus, get opened() { return opened }, unmount: () => effects.forEach((effect) => effect.cleanup?.()) }
}

await check('row refresh/more stop propagation, show pending/check, and clean success timer on unmount', async () => {
	const pending = deferred()
	let requests = 0
	const f = rowFixture(() => { requests++; return pending.promise })
	const row = f.render()
	const buttons = f.all(row, 'Button')
	for (const button of buttons) {
		let stopped = false
		button.props.onPress({ stopPropagation: () => { stopped = true } })
		if (!stopped) row.props.onPress()
	}
	assert.equal(f.opened, 0)
	assert.equal(f.menus.length, 1)
	void f.menus[0]()
	assert.equal(requests, 1)
	assert.equal(f.all(f.render(), 'Spinner').length, 1)
	pending.resolve()
	await flush()
	assert.ok(f.all(f.render(), 'Icon').some((node) => node.props.name === 'checkmark-circle'))
	assert.equal(f.clock.pending, 1)
	f.unmount()
	assert.equal(f.clock.pending, 0)
})

await check('row refresh errors stay visible and more-menu refresh uses the same state', async () => {
	const f = rowFixture(async () => { throw new Error('missing page') })
	f.all(f.render(), 'Button')[1].props.onPress({ stopPropagation() {} })
	await f.menus[0]()
	assert.ok(f.all(f.render(), 'Icon').some((node) => node.props.name === 'alert-circle'))
	assert.equal(f.alerts[0][1], 'missing page')
	assert.equal(f.clock.pending, 0)
	f.unmount()
})

await check('unmount during an in-flight refresh cannot schedule a late success timer', async () => {
	const pending = deferred()
	const f = rowFixture(() => pending.promise)
	f.all(f.render(), 'Button')[0].props.onPress({ stopPropagation() {} })
	f.unmount()
	pending.resolve()
	await flush()
	assert.equal(f.clock.pending, 0)
})

await check('refresh retains confirmed song artwork over empty, invalid and stale valid latest URLs', async () => {
	for (const incoming of ['', 'invalidhttp://broken', 'https://example.com/stale-but-valid.jpg']) {
		const verified = 'https://example.com/confirmed.jpg'
		const original = { id: 'remote:Netease:42', platform: 'Netease',
			remoteBinding: { ...ref('Netease'), remoteSongKeys: ['Netease:1', 'Netease:2'] },
			songs: [song('1', 'Netease', { artwork: verified, verifiedArtwork: verified, localAdded: true }),
				song('2', 'Netease'), song('1', 'QQ', { artwork: 'https://qq.test/1.jpg', localAdded: true })] }
		const f = fixture([{ code: 200, playlist: { trackCount: 2,
			tracks: [netSong(3), { ...netSong(1), al: { name: 'latest album', picUrl: incoming } }],
			coverImgUrl: 'https://example.com/latest-playlist.jpg' } }], [original])
		const refreshed = await f.refreshRemotePlaylist(original.id)
		assert.deepEqual(plain(refreshed.songs.map(f.songKey)), ['Netease:3', 'Netease:1', 'QQ:1'])
		const kept = refreshed.songs[1]
		assert.equal(kept.artwork, verified)
		assert.equal(kept.verifiedArtwork, verified)
		assert.equal(kept.localAdded, true)
		assert.equal(kept.album, 'latest album')
		assert.equal(kept.artist, 'new artist')
		assert.equal(refreshed.songs[2].artwork, 'https://qq.test/1.jpg')
		assert.equal(refreshed.coverImg, 'https://example.com/latest-playlist.jpg')
		assert.equal(f.calls.length, 1, 'refresh adds no image prefetch')
		assert.equal(f.writes[0][0].songs[1].verifiedArtwork, verified)
	}
})

await check('song metadata merge preserves usable legacy covers only when latest artwork is invalid', () => {
	const f = fixture()
	const old = song('1', 'Netease', { artwork: 'https://example.com/old.jpg' })
	const existing = { id: 'remote:Netease:42', songs: [old], remoteBinding: ref('Netease') }
	for (const artwork of ['', 'invalidhttp://broken', 'https://example.com/new.jpg']) {
		const latest = { ...existing, songs: [song('1', 'Netease', { artwork })] }
		const result = f.mergeRemotePlaylist(existing, latest)
		assert.equal(result.songs[0].artwork, artwork.startsWith('https:') ? artwork : old.artwork)
		assert.equal(result.songs[0].verifiedArtwork, undefined)
	}
	const foreign = { ...existing, songs: [song('1', 'QQ', { artwork: 'https://qq.test/one.jpg', verifiedArtwork: 'https://qq.test/one.jpg' })] }
	assert.equal(f.mergeRemotePlaylist(foreign, { ...existing, songs: [song('1', 'Netease')] }).songs[0].artwork, '')
	const verified = 'http://example.com/exact-confirmed.jpg'
	const confirmed = { ...existing, songs: [{ ...old, artwork: verified, verifiedArtwork: verified }] }
	const merged = f.mergeRemotePlaylist(confirmed, { ...existing, songs: [song('1', 'Netease')] })
	assert.equal(merged.songs[0].artwork, verified)
	assert.equal(merged.songs[0].verifiedArtwork, verified)
})

await check('failed detail batches keep older valid metadata and every inventory slot; successful omissions remain unavailable', async () => {
	for (const failed of [true, false]) {
		const old = song('2', 'Netease', { title: 'saved title', artist: 'saved artist', album: 'saved album', duration: 99,
			artwork: 'https://saved/2.jpg', localAdded: true })
		const original = { id: 'remote:Netease:42', songs: [old], remoteBinding: { ...ref('Netease'), remoteSongKeys: ['Netease:2'] } }
		const f = fixture([{ code: 200, playlist: { trackCount: 3, trackIds: [1, 2, 3].map(id => ({ id })), tracks: [netSong(1)] } },
			...(failed ? [new Error('offline'), new Error('offline')] : [{ code: 200, songs: [] }])], [original])
		const result = await f.refreshRemotePlaylist(original.id)
		assert.deepEqual(plain(result.songs.map(song => song.id)), ['1', '2', '3'])
		const kept = result.songs[1]
		for (const field of ['title', 'artist', 'album', 'duration', 'localAdded']) assert.equal(kept[field], old[field])
		assert.equal(!!kept.unavailable, !failed)
		assert.equal(result.songs[2].unavailable, true)
		assert.deepEqual(plain(result.neteaseCompleteness.failedSongIds), failed ? ['2', '3'] : [])
	}
})
await check('a promoted verified head cover survives refresh and reimport without changing explicit custom-cover refresh semantics', () => {
	const f = fixture(), artwork = 'https://manual/head.jpg'
	const head = song('1', 'Netease', { artwork, verifiedArtwork: artwork })
	const original = { id: 'remote:Netease:42', artwork, coverImg: artwork, songs: [head], remoteBinding: { ...ref('Netease'), remoteSongKeys: ['Netease:1'] } }
	f.playlists = [original]
	const latest = { ...original, artwork: 'https://remote/list.jpg', coverImg: 'https://remote/list.jpg', songs: [song('1', 'Netease')] }
	assert.equal(f.mergeRemotePlaylist(original, latest).coverImg, artwork)
	assert.equal(f.importRemotePlaylist(latest).coverImg, artwork)
	const removed = f.mergeRemotePlaylist(original, { ...latest, songs: [song('2', 'Netease')], remoteBinding: { ...ref('Netease'), remoteSongKeys: ['Netease:2'] } })
	assert.equal(removed.coverImg, latest.coverImg)
})
await check('malformed detail aborts sibling lanes immediately and starts no later batches', async () => {
	const ids = Array.from({ length: 1000 }, (_, i) => ({ id: i + 1 }))
	const pending = (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
	const f = fixture([{ code: 200, playlist: { trackCount: 1000, trackIds: ids, tracks: [] } },
		{ code: 200, songs: [netSong(9999)] }, pending, pending])
	const task = f.fetchRemotePlaylist(ref('Netease'))
	const rejected = assert.rejects(task, /ID/)
	await rejected
	await flush()
	assert.equal(f.clock.pending, 0, 'Fatal validation must not wait for sibling network timeouts')
	assert.equal(f.calls.length, 4)
})
await check('overall import deadline aborts repeated slow batches and preserves stored data', async () => {
	const ids = Array.from({ length: 2201 }, (_, i) => ({ id: i + 1 }))
	const pending = (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
	const original = { id: 'remote:Netease:42', songs: [song('old')], remoteBinding: ref('Netease') }
	const f = fixture([{ code: 200, playlist: { trackCount: ids.length, trackIds: ids, tracks: [netSong(1)] } }, ...Array(40).fill(pending)], [original])
	const rejected = assert.rejects(f.refreshRemotePlaylist(original.id), /超时/)
	await flush(); await flush()
	for (let i = 0; i < 6; i++) { f.clock.advance(20000); await flush(); await flush() }
	await rejected; await flush()
	assert.equal(f.writes.length, 0)
	assert.equal(f.playlists[0], original)
	assert.equal(f.clock.pending, 0)
})
for (const tracks of [[netSong(1), netSong(1)], [netSong(9999)]]) {
	await check('invalid inline inventory details fail closed rather than being silently discarded', async () => {
		const f = fixture([{ code: 200, playlist: { trackCount: 1, trackIds: [{ id: 1 }], tracks } }])
		await assert.rejects(f.fetchRemotePlaylist(ref('Netease')), /ID/)
		assert.equal(f.calls.length, 1)
	})
}

finish()
