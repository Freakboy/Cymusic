import axios from 'axios'
import type { Track } from '@/player/types'

export type HotKind = 'songs' | 'artists' | 'albums' | 'playlists'
export const HOT_PAGE_SIZES: Record<HotKind, number> = {
	songs: 20,
	artists: 80,
	albums: 20,
	playlists: 10,
}
export const HOT_SONGS_URL =
	'https://c.y.qq.com/v8/fcg-bin/fcg_v8_toplist_cp.fcg?topid=26&format=json'
export const HOT_PLAYLISTS_URL =
	'https://c.y.qq.com/splcloud/fcgi-bin/fcg_get_diss_by_tag.fcg?categoryId=10000000&sortId=5&sin=0&ein=9&format=json&inCharset=utf8&outCharset=utf-8'
export const HOT_CATALOGUE_URL = 'https://u.y.qq.com/cgi-bin/musicu.fcg'

// Browse QQ charts/catalogues directly, without substituting keyword search results.
export async function fetchSearchHot(
	kind: HotKind,
	signal?: AbortSignal,
	page = 0,
): Promise<Track[]> {
	if (!Number.isSafeInteger(page) || page < 0 || page > 99) throw new Error('Invalid hot page')
	if (signal?.aborted) throw new Error('HOT_CANCELLED')
	const playlistUrl = HOT_PLAYLISTS_URL.replace(
		'sin=0&ein=9',
		`sin=${page * 10}&ein=${page * 10 + 9}`,
	)
	const catalogue =
		kind === 'artists'
			? {
					singerList: {
						module: 'Music.SingerListServer',
						method: 'get_singer_list',
						// This endpoint uses fixed 80-singer pages; smaller offsets repeat page one.
						param: {
							area: -100,
							sex: -100,
							genre: -100,
							index: -100,
							sin: page * 80,
							cur_page: page + 1,
						},
					},
				}
			: kind === 'albums'
				? {
						new_album: {
							module: 'newalbum.NewAlbumServer',
							method: 'get_new_album_info',
							// QQ's mainland new-release catalogue uses start, not sin.
							param: { area: 1, start: page * 20, num: 20 },
						},
					}
				: undefined
	const url = catalogue ? HOT_CATALOGUE_URL : kind === 'songs' ? HOT_SONGS_URL : playlistUrl
	const response = await axios.get(url, {
		signal,
		timeout: 10000,
		headers: { referer: 'https://y.qq.com/' },
		...(catalogue ? { params: { data: JSON.stringify(catalogue) } } : {}),
	})
	if (signal?.aborted) throw new Error('HOT_CANCELLED')
	const body = response.data
	const result =
		kind === 'artists' ? body?.singerList : kind === 'albums' ? body?.new_album : undefined
	const list =
		kind === 'songs'
			? body?.songlist
			: kind === 'artists'
				? result?.data?.singerlist
				: kind === 'albums'
					? result?.data?.albums
					: body?.data?.list
	if (
		body?.code !== 0 ||
		(body.subcode != null && body.subcode !== 0) ||
		(catalogue && result?.code !== 0) ||
		!Array.isArray(list)
	)
		throw new Error(
			`Invalid hot ${kind} response (code=${String(body?.code)}, subcode=${String(body?.subcode)}, catalogue=${String(result?.code)})`,
		)
	const tracks: Track[] = list.slice(0, HOT_PAGE_SIZES[kind]).map((entry) => {
		if (kind === 'artists')
			return {
				id: String(entry.singer_mid || ''),
				title: entry.singer_name,
				artist: entry.singer_name,
				isArtist: true,
				singerMID: entry.singer_mid,
				artwork: `https://y.gtimg.cn/music/photo_new/T001R500x500M000${entry.singer_mid}.jpg`,
			}
		if (kind === 'albums')
			return {
				id: String(entry.mid || ''),
				title: entry.name,
				artist: (entry.singers || []).map((artist: { name: string }) => artist.name).join(', '),
				searchKind: 'albums',
				albumMID: entry.mid,
				artwork: `https://y.gtimg.cn/music/photo_new/T002R500x500M000${entry.photo?.pic_mid || entry.mid}.jpg`,
			}
		if (kind === 'playlists')
			return {
				id: String(entry.dissid || ''),
				title: entry.dissname,
				artist: entry.creator?.name || '',
				artwork: entry.imgurl?.replace(/^http:/, 'https:'),
				searchKind: 'playlists',
			}
		const song = entry.data
		return {
			id: String(song?.songmid || ''),
			songmid: song?.songmid,
			platform: 'tx',
			title: song?.songname,
			artist: (song?.singer || []).map((artist: { name: string }) => artist.name).join(', '),
			album: song?.albumname,
			duration: song?.interval,
			artwork: song?.albummid
				? `https://y.gtimg.cn/music/photo_new/T002R800x800M000${song.albummid}.jpg`
				: undefined,
		}
	})
	if (
		(!tracks.length && (kind === 'songs' || page === 0)) ||
		tracks.some((track) => !track.id || !track.title)
	)
		throw new Error(`Incomplete hot ${kind} response`)
	const seen = new Set<string>()
	return tracks.filter((track) => {
		if (seen.has(track.id)) return false
		seen.add(track.id)
		return true
	})
}
