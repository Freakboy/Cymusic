import { useEffect, useRef, useState } from 'react'
import { unknownTrackImageUri } from '@/constants/images'
import { usableArtwork } from '@/utils/imageUtils'
import { recoverPlaylistCoverArtwork } from '@/helpers/playlistArtworkRecovery'

/** Defaults are display-only: do not overwrite a remotely refreshable cover. */
export function usePlaylistArtwork(playlist?: { id?: string; coverImg?: string; artwork?: string; customCover?: boolean } | null) {
	const candidates = [...new Set([usableArtwork(playlist?.coverImg), usableArtwork(playlist?.artwork)].filter((uri): uri is string => !!uri))]
	const identity = JSON.stringify([playlist?.id, candidates])
	const [failures, setFailures] = useState<{ identity: string; urls: string[] }>({ identity, urls: [] })
	const failed = failures.identity === identity ? failures.urls : []
	const uri = candidates.find(value => !failed.includes(value)) ?? unknownTrackImageUri
	const token = JSON.stringify([identity, uri])
	const current = useRef(token)
	current.current = token
	const id = playlist?.id
	const custom = playlist?.customCover
	useEffect(() => {
		if (id && !custom && uri === unknownTrackImageUri) {
			void recoverPlaylistCoverArtwork(id, candidates).catch(() => {})
		}
		// identity includes the candidate URLs; defaults never become persisted covers.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [id, custom, identity, uri])
	return {
		source: { uri },
		placeholder: { uri: unknownTrackImageUri },
		onError: () => {
			if (current.current !== token || uri === unknownTrackImageUri) return
			setFailures({ identity, urls: [...failed, uri] })
		},
	}
}
