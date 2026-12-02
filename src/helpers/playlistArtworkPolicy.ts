import { usableArtwork } from '@/utils/imageUtils'

export const PLAYLIST_ARTWORK_HEAD_LIMIT = 3

/** Stable list order, not completion order. Never replace an explicit custom cover. */
export function withHeadSongCover<T extends { customCover?: boolean; artwork?: string; coverImg?: string;
	songs: { artwork?: string; verifiedArtwork?: string }[] }>(playlist: T): T {
	if (playlist.customCover) return playlist
	const artwork = playlist.songs.slice(0, PLAYLIST_ARTWORK_HEAD_LIMIT)
		.find(song => usableArtwork(song.artwork) && song.verifiedArtwork === song.artwork)?.artwork
	return artwork && (playlist.artwork !== artwork || playlist.coverImg !== artwork)
		? { ...playlist, artwork, coverImg: artwork } : playlist
}
