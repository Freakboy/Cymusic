import { Image } from 'expo-image'
import { playListsStore } from '@/player/PlayerStore'
import PersistStatus from '@/store/PersistStatus'
import { usableArtwork, neteaseArtworkKey } from '@/utils/imageUtils'
import { repairNeteaseArtwork } from './neteaseArtwork'
import { PLAYLIST_ARTWORK_HEAD_LIMIT, withHeadSongCover } from './playlistArtworkPolicy'

// Image decodes are separately bounded, including requests whose JS deadline expired.
let running = 0
const waiting: (() => void)[] = []
function verifyImage(uri: string, active: () => boolean): Promise<boolean> {
	return new Promise(resolve => {
		if (waiting.length >= 32 || !active()) { resolve(false); return }
		let expired = false
		const timer = setTimeout(() => { expired = true; resolve(false) }, 8000)
		const run = () => {
			if (expired || !active()) { clearTimeout(timer); resolve(false); waiting.shift()?.(); return }
			running++
			void (async () => {
				try {
					const image = await Image.loadAsync(uri, { maxWidth: 512, maxHeight: 512 })
					try { resolve(!expired && active() && image.width > 0 && image.height > 0) }
					finally { image.release() }
				} catch { resolve(false) }
				finally {
					clearTimeout(timer)
					running--
					waiting.shift()?.()
				}
			})()
		}
		if (running < 2) run()
		else waiting.push(run)
	})
}

const jobs = new Map<string, symbol>()
const headKey = (list: IMusic.PlayList) => JSON.stringify([list.remoteBinding?.platform,
	list.remoteBinding?.remoteId, list.songs.slice(0, PLAYLIST_ARTWORK_HEAD_LIMIT).map(song => [song.platform, song.id])])

/** Best effort after explicit refresh; never crawls beyond the first three songs. */
export async function recoverPlaylistHeadArtwork(playlistId: string): Promise<void> {
	const original = (playListsStore.getValue() ?? []).find((list: IMusic.PlayList) => list.id === playlistId)
	if (!original) return
	const token = Symbol(), key = headKey(original)
	jobs.set(playlistId, token)
	const latest = () => (playListsStore.getValue() ?? []).find((list: IMusic.PlayList) => list.id === playlistId)
	const active = () => {
		const list = latest()
		return jobs.get(playlistId) === token && !!list && headKey(list) === key
	}
	const confirmed = new Map<string, { artwork: string; previous: IMusic.IMusicItem }>()
	try {
		for (const song of original.songs.slice(0, PLAYLIST_ARTWORK_HEAD_LIMIT)) {
			if (!active()) return
			if (song.verifiedArtwork && song.verifiedArtwork === usableArtwork(song.artwork)) continue
			const failed: string[] = []
			let artwork = usableArtwork(song.artwork)
			if (artwork && !await verifyImage(artwork, active)) { failed.push(artwork); artwork = undefined }
			if (!artwork && neteaseArtworkKey(song) && active()) {
				const detail = await repairNeteaseArtwork(song, failed, { detailOnly: true, isActive: active })
				const candidate = detail.artwork
				if (candidate && await verifyImage(candidate, active)) artwork = candidate
			}
			if (artwork) confirmed.set(JSON.stringify([song.platform, song.id]), { artwork, previous: song })
		}
		if (!active()) return
		const lists = playListsStore.getValue() ?? []
		const next = lists.map(list => {
			if (list.id !== playlistId) return list
			const songs = list.songs.map(song => {
				const found = confirmed.get(JSON.stringify([song.platform, song.id]))
				if (!found || song.artwork !== found.previous.artwork || song.verifiedArtwork !== found.previous.verifiedArtwork) return song
				return { ...song, artwork: found.artwork, verifiedArtwork: found.artwork }
			})
			return withHeadSongCover(songs.some((song, index) => song !== list.songs[index]) ? { ...list, songs } : list)
		})
		if (!next.some((list, index) => list !== lists[index])) return
		PersistStatus.set('music.playLists', next)
		playListsStore.setValue(next)
	} finally { if (jobs.get(playlistId) === token) jobs.delete(playlistId) }
}
