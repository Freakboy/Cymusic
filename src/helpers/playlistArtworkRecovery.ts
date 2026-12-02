import { playListsStore } from '@/player/PlayerStore'
import PersistStatus from '@/store/PersistStatus'
import { usableArtwork, neteaseArtworkKey } from '@/utils/imageUtils'
import { artworkRefreshRevision, repairNeteaseArtwork } from './neteaseArtwork'
import { PLAYLIST_ARTWORK_HEAD_LIMIT, withHeadSongCover } from './playlistArtworkPolicy'
import { verifyArtworkImage as verifyImage } from './artworkImage'

const jobs = new Map<string, symbol>()
const headKey = (list: IMusic.PlayList) => JSON.stringify([list.remoteBinding?.platform,
	list.remoteBinding?.remoteId, list.songs.slice(0, PLAYLIST_ARTWORK_HEAD_LIMIT).map(song => [song.platform, song.id])])

/** Best effort after explicit refresh; never crawls beyond the first three songs. */
export async function recoverPlaylistHeadArtwork(playlistId: string, failedCovers: readonly string[] = []): Promise<void> {
	const original = (playListsStore.getValue() ?? []).find((list: IMusic.PlayList) => list.id === playlistId)
	if (!original) return
	const token = Symbol(), key = headKey(original)
	jobs.set(playlistId, token)
	const latest = () => (playListsStore.getValue() ?? []).find((list: IMusic.PlayList) => list.id === playlistId)
	const active = () => {
		const list = latest()
		return jobs.get(playlistId) === token && !!list && headKey(list) === key
	}
	const repairs = new Map<string, { artwork?: string; previous: IMusic.IMusicItem; revision: number }>()
	try {
		for (const song of original.songs.slice(0, PLAYLIST_ARTWORK_HEAD_LIMIT)) {
			if (!active()) return
			if (song.verifiedArtwork && song.verifiedArtwork === usableArtwork(song.artwork) && !failedCovers.includes(song.verifiedArtwork)) continue
			const revision = artworkRefreshRevision(song)
			const started = Date.now()
			const songActive = () => active() && artworkRefreshRevision(song) === revision && Date.now() - started < 24000
			const failed = [...failedCovers]
			let artwork = failed.includes(song.artwork) ? undefined : usableArtwork(song.artwork)
			if (artwork && !await verifyImage(artwork, songActive)) { failed.push(artwork); artwork = undefined }
			if (!artwork && neteaseArtworkKey(song) && songActive()) {
				const detail = await repairNeteaseArtwork(song, failed, { detailOnly: true, isActive: songActive })
				for (const candidate of [...new Set(detail.candidates ?? [detail.artwork])].slice(0, 16)) {
					if (!candidate || !songActive()) break
					if (failed.includes(candidate)) continue
					if (await verifyImage(candidate, songActive)) { artwork = candidate; break }
				}
			}
			// A failed cover is no longer verified, even if its replacement fails too.
			// Otherwise it masks a usable later head on every subsequent promotion.
			if (artwork || (song.verifiedArtwork && failedCovers.includes(song.verifiedArtwork))) {
				repairs.set(JSON.stringify([song.platform, song.id]), { artwork, previous: song, revision })
			}
		}
		if (!active()) return
		const lists = playListsStore.getValue() ?? []
		const next = lists.map(list => {
			if (list.id !== playlistId) return list
			const songs = list.songs.map(song => {
				const found = repairs.get(JSON.stringify([song.platform, song.id]))
				if (!found || artworkRefreshRevision(song) !== found.revision || song.artwork !== found.previous.artwork || song.verifiedArtwork !== found.previous.verifiedArtwork) return song
				return { ...song, artwork: found.artwork ?? song.artwork, verifiedArtwork: found.artwork }
			})
			return withHeadSongCover(songs.some((song, index) => song !== list.songs[index]) ? { ...list, songs } : list)
		})
		if (!next.some((list, index) => list !== lists[index])) return
		PersistStatus.set('music.playLists', next)
		playListsStore.setValue(next)
	} finally { if (jobs.get(playlistId) === token) jobs.delete(playlistId) }
}

const coverAttempts = new Map<string, { key: string; expires: number }>()

/** Failed library covers get one bounded head repair per identity/minute, shared by all mounts. */
export async function recoverPlaylistCoverArtwork(playlistId: string, failed: readonly string[] = []): Promise<void> {
	const list = (playListsStore.getValue() ?? []).find(item => item.id === playlistId)
	if (!list || list.customCover || !list.songs.length || jobs.has(playlistId)) return
	const key = JSON.stringify([headKey(list), list.coverImg, list.artwork])
	const previous = coverAttempts.get(playlistId)
	if (previous?.key === key && previous.expires > Date.now()) return
	coverAttempts.delete(playlistId)
	coverAttempts.set(playlistId, { key, expires: Date.now() + 60000 })
	if (coverAttempts.size > 128) coverAttempts.delete(coverAttempts.keys().next().value!)
	await recoverPlaylistHeadArtwork(playlistId, failed)
}
