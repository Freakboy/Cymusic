import { currentMusicStore, importedLocalMusicStore, playListsStore } from '@/player/PlayerStore'
import PersistStatus from '@/store/PersistStatus'
import { getPlayList, setPlayList } from '@/store/playList'
import { neteaseArtworkKey, usableArtwork } from '@/utils/imageUtils'
import { neteaseImage, normalizeNeteaseSong, requestJson } from './userApi/remotePlaylist'
import { PLAYLIST_ARTWORK_HEAD_LIMIT, withHeadSongCover } from './playlistArtworkPolicy'

export type ArtworkTrack = { id?: string | number; platform?: string; artwork?: string; verifiedArtwork?: string }
/** A candidate is not proof of an image download. Confirm with Image.onLoad. */
export type ArtworkRepairResult = { artwork: string; candidates?: string[]; retryable?: boolean; retryAt?: number }

export function neteaseArtworkCandidates(artwork?: string): string[] {
	const uri = usableArtwork(artwork)
	if (!uri || !/^https?:/.test(uri)) return []
	const urls = [uri]
	const url = new URL(uri)
	if (/^p\d+c?\.music\.126\.net$/.test(url.hostname)) {
		const id = url.pathname.match(/\/(\d+)\.(?:jpg|png|webp)$/i)?.[1]
		if (id) urls.push(neteaseImage(id))
		for (const source of [...urls]) {
			for (const host of ['p1.music.126.net', 'p2.music.126.net', 'p3.music.126.net']) {
				const next = new URL(source)
				next.protocol = 'https:'
				next.hostname = host
				urls.push(next.href)
			}
		}
	}
	return [...new Set(urls.filter(Boolean))].slice(0, 8)
}

type DetailResult = { expires: number; urls: string[] }
const inFlight = new Map<string, Promise<DetailResult>>()
const demand = new Map<string, (() => boolean)[]>()
const cache = new Map<string, { expires: number; urls: string[] }>()
const waiting: (() => void)[] = []
let running = 0

const refreshListeners = new Map<string, Set<(uri: string, revision: number) => void>>()
const refreshRevisions = new Map<string, number>()
let refreshSequence = 0
export const artworkRefreshRevision = (track: ArtworkTrack) => refreshRevisions.get(neteaseArtworkKey(track) ?? '') ?? 0
export function subscribeArtworkRefresh(track: ArtworkTrack, listener: (uri: string, revision: number) => void) {
	const key = neteaseArtworkKey(track)
	if (!key) return () => {}
	const listeners = refreshListeners.get(key) ?? new Set<(uri: string, revision: number) => void>()
	refreshListeners.set(key, listeners)
	listeners.add(listener)
	return () => { listeners.delete(listener); if (!listeners.size) refreshListeners.delete(key) }
}
/** Exact-ID refresh. UI callers supply a decoder so success means saved, not merely a candidate. */
export async function refreshTrackArtwork(track: ArtworkTrack, verify?: (uri: string, active: () => boolean) => Promise<boolean>): Promise<boolean> {
	const key = neteaseArtworkKey(track)
	if (!key) return false
	const revision = ++refreshSequence
	refreshRevisions.delete(key)
	refreshRevisions.set(key, revision)
	if (refreshRevisions.size > 128) refreshRevisions.delete(refreshRevisions.keys().next().value!)
	updates.delete(key)
	cache.delete(String(track.id))
	const started = Date.now()
	let expired = false
	const active = () => !expired && refreshRevisions.get(key) === revision && Date.now() - started < 24000 &&
		(!!verify || !!refreshListeners.get(key)?.size)
	const refresh = async () => {
		const result = await repairNeteaseArtwork(track, [], { detailOnly: true, isActive: active })
		if (!result.artwork || !active()) return false
		if (verify) {
			for (const uri of (result.candidates ?? [result.artwork]).slice(0, 16)) {
				if (!active()) return false
				const requestUri = `${uri}${uri.includes('?') ? '&' : '?'}cymusicArtworkRetry=${started}-${revision}`
				if (!await verify(requestUri, active) || !active()) continue
				updateTrackArtwork(track, uri, { revision, manual: true })
				for (const listener of [...(refreshListeners.get(key) ?? [])]) listener(uri, revision)
				return true
			}
			return false
		}
		for (const listener of [...(refreshListeners.get(key) ?? [])]) listener(result.artwork, revision)
		return !!refreshListeners.get(key)?.size
	}
	if (!verify) return refresh()
	// This includes waiting for the shared detail/decode queues, not just native loading.
	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		return await Promise.race([refresh(), new Promise<boolean>(resolve => {
			timer = setTimeout(() => { expired = true; resolve(false) }, 24000)
		})])
	} finally { if (timer !== undefined) clearTimeout(timer) }
}

function detailArtwork(id: string, isActive: () => boolean = () => true): Promise<DetailResult> {
	const cached = cache.get(id)
	if (cached && cached.expires > Date.now()) return Promise.resolve(cached)
	const pending = inFlight.get(id)
	if (pending) { demand.get(id)?.push(isActive); return pending }
	if (!isActive()) return Promise.resolve({ urls: [], expires: Date.now() + 1000 })
	if (waiting.length >= 32) return Promise.resolve({ urls: [], expires: Date.now() + 1000 })
	const consumers = [isActive]
	demand.set(id, consumers)
	const task = new Promise<DetailResult>((resolve) => {
		const run = async () => {
			if (!consumers.some(active => active())) {
				inFlight.delete(id)
				demand.delete(id)
				resolve({ urls: [], expires: Date.now() + 1000 })
				waiting.shift()?.()
				return
			}
			running++
			let urls: string[] = []
			let transient = false
			try {
				const data = await requestJson(`https://music.163.com/api/song/detail?ids=${encodeURIComponent(`[${id}]`)}`)
				const song = data?.songs?.find((item: any) => String(item?.id) === id)
				if (song) {
					// A syntactically valid picUrl can still contain an obsolete ID/hash.
					const albums = [song.al, song.album]
					const primary = [...new Set([
						...albums.map(album => neteaseImage(album?.pic_str, album?.picId_str, album?.picId, album?.pic)),
						normalizeNeteaseSong(song).artwork,
						...albums.map(album => album?.picUrl),
					].map(usableArtwork).filter((uri): uri is string => !!uri && /^https?:/.test(uri)))]
					// Try distinct metadata alternatives before spending time on every CDN mirror.
					urls = [...new Set([...primary, ...primary.flatMap(neteaseArtworkCandidates)])].slice(0, 16)
				}
			} catch { transient = true }
			cache.delete(id)
			const result = { expires: Date.now() + (urls.length ? 300000 : transient ? 5000 : 60000), urls }
			cache.set(id, result)
			if (cache.size > 128) cache.delete(cache.keys().next().value!)
			inFlight.delete(id)
			demand.delete(id)
			running--
			resolve(result)
			waiting.shift()?.()
		}
		if (running < 2) void run()
		else waiting.push(() => { void run() })
	})
	inFlight.set(id, task)
	return task
}

/** Visible/current recovery or bounded head recovery after explicit refresh; never a full-list crawl. */
export async function repairNeteaseArtwork(
	track: ArtworkTrack,
	failed: readonly string[] = [],
	options: { detailOnly?: boolean; isActive?: () => boolean } = {},
): Promise<ArtworkRepairResult> {
	if (!neteaseArtworkKey(track)) return { artwork: '' }
	let candidates = options.detailOnly ? [] : neteaseArtworkCandidates(track.artwork).filter(url => !failed.includes(url))
	if (!candidates.length) {
		const detail = await detailArtwork(String(track.id), options.isActive)
		candidates = detail.urls.filter(url => !failed.includes(url))
		if (!candidates.length) {
			// Download failures invalidate positive candidate cache, not persisted verified artwork.
			if (detail.urls.length) {
				const rejected = { urls: [], expires: Date.now() + 5000 }
				cache.set(String(track.id), rejected)
				return { artwork: '', candidates, retryable: true, retryAt: rejected.expires }
			}
			return { artwork: '', candidates, retryable: true, retryAt: detail.expires }
		}
	}
	return { artwork: candidates[0] || '', candidates }
}

const updates = new Map<string, { artwork: string; previousVerified?: string; previousArtwork?: string; manual?: boolean; revision?: number }>()
let persistTimer: ReturnType<typeof setTimeout> | undefined

/** Enqueue only artwork confirmed by Image.onLoad (or a verified image response). */
export function updateTrackArtwork(track: ArtworkTrack, artwork: string, confirmation: { revision?: number; manual?: boolean } = {}): void {
	const key = neteaseArtworkKey(track)
	if (!key || !usableArtwork(artwork)) return
	if (confirmation.revision !== undefined && confirmation.revision !== artworkRefreshRevision(track)) return
	if (track.artwork === artwork && track.verifiedArtwork === artwork) {
		const lists = playListsStore.getValue() ?? PersistStatus.get('music.playLists') ?? []
		// A manual confirmation can still promote an already-verified head image.
		if (!lists.some(list => list.songs.slice(0, PLAYLIST_ARTWORK_HEAD_LIMIT)
			.some(song => neteaseArtworkKey(song) === key) && withHeadSongCover(list) !== list)) return
	}
	updates.set(key, { artwork, previousVerified: track.verifiedArtwork, previousArtwork: track.artwork, ...confirmation })
	if (confirmation.manual) flushTrackArtworkUpdates()
	else if (persistTimer === undefined) persistTimer = setTimeout(flushTrackArtworkUpdates, 250)
}

/** One traversal/write per collection per batch; read latest stores at flush time. */
export function flushTrackArtworkUpdates(): void {
	if (persistTimer !== undefined) clearTimeout(persistTimer)
	persistTimer = undefined
	if (!updates.size) return
	const batch = new Map(updates)
	updates.clear()
	const patch = <T extends ArtworkTrack>(track: T): T => {
		const key = neteaseArtworkKey(track)
		const update = key ? batch.get(key) : undefined
		if (update?.revision !== undefined && update.revision !== artworkRefreshRevision(track)) return track
		if (!update?.manual && track.verifiedArtwork && track.verifiedArtwork !== update?.previousVerified &&
			track.verifiedArtwork !== update?.previousArtwork && track.verifiedArtwork !== update?.artwork) return track
		const artwork = update?.artwork
		return artwork && (artwork !== track.artwork || artwork !== track.verifiedArtwork)
			? { ...track, artwork, verifiedArtwork: artwork } : track
	}
	const patchList = <T extends ArtworkTrack>(tracks: T[]): T[] => {
		const next = tracks.map(patch)
		return next.some((track, index) => track !== tracks[index]) ? next : tracks
	}
	const lists = playListsStore.getValue() ?? PersistStatus.get('music.playLists') ?? []
	const next = lists.map(list => {
		const songs = patchList(list.songs)
		const headAffected = songs.slice(0, PLAYLIST_ARTWORK_HEAD_LIMIT).some(song => batch.has(neteaseArtworkKey(song) ?? ''))
		const next = songs === list.songs ? list : { ...list, songs }
		return headAffected ? withHeadSongCover(next) : next
	})
	if (next.some((list, index) => list !== lists[index])) {
		playListsStore.setValue(next)
		PersistStatus.set('music.playLists', next)
	}
	const local = importedLocalMusicStore.getValue() ?? PersistStatus.get('music.importedLocalMusic') ?? []
	const nextLocal = patchList(local)
	if (nextLocal !== local) {
		importedLocalMusicStore.setValue(nextLocal)
		PersistStatus.set('music.importedLocalMusic', nextLocal)
	}
	const queue = getPlayList()
	const nextQueue = patchList(queue)
	if (nextQueue !== queue) setPlayList(nextQueue)
	const current = currentMusicStore.getValue()
	if (current && patch(current) !== current) {
		currentMusicStore.setValue(patch(current))
		PersistStatus.set('music.musicItem', patch(current))
	}
}
