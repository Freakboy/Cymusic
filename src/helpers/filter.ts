import { Artist, Playlist } from './types'

export const trackTitleFilter = (title: string) => (track: any) =>
	track.title?.toLowerCase().includes(title.toLowerCase())

export function filterPlaylistTracks<T extends { title?: string; artist?: string; album?: string }>(
	tracks: T[],
	search: string,
): T[] {
	const normalize = (value: string) => value.normalize('NFKC').toLowerCase()
	const terms = normalize(search).trim().split(/\s+/).filter(Boolean)
	if (!terms.length) return tracks
	return tracks.filter((track) => {
		const fields = [track.title, track.artist, track.album]
			.filter((value): value is string => typeof value === 'string')
			.map(normalize)
		return terms.every((term) => fields.some((field) => field.includes(term)))
	})
}

export const artistNameFilter = (name: string) => (artist: Artist) =>
	artist.name.toLowerCase().includes(name.toLowerCase())

export const playlistNameFilter = (name: string) => (playlist: Playlist) =>
	playlist.title.toLowerCase().includes(name.toLowerCase())
