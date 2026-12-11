import { fontSize } from '@/constants/tokens'
import { generateTracksListId } from '@/helpers/miscellaneous'
import { Playlist } from '@/helpers/types'
import { useDefaultStyles } from '@/styles'
import { ReactNode, useMemo } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { Image } from 'expo-image'
import type { Track } from '@/player/types'
import { QueueControls } from './QueueControls'
import { TracksList, TracksListProps } from './TracksList'
import { usePlaylistArtwork } from '@/hooks/usePlaylistArtwork'

type PlaylistTracksListProps = {
	playlist: Playlist
	tracks: Track[]
	visibleTracks?: Track[]
	allowDelete?: boolean
	onDeleteTrack?: TracksListProps['onDeleteTrack']
	headerAccessory?: ReactNode
	showImportMenu?: boolean
	onImportTrack?: () => void
	isMultiSelectMode?: boolean
	selectedTracks?: Set<string>
	toggleMultiSelectMode?: () => void
	onToggleSelection?: (trackId: string) => void
	onSelectAll?: () => void
	deleteSelectedTracks?: () => void
	exportSelectedTracks?: () => void
} & Pick<TracksListProps, 'scrollEnabled' | 'style' | 'contentInsetAdjustmentBehavior' | 'emptyMessage' | 'scrollResetKey'>

export const PlaylistTracksList = ({
	playlist,
	tracks,
	visibleTracks,
	emptyMessage,
	scrollResetKey,
	scrollEnabled = false,
	style,
	contentInsetAdjustmentBehavior,
	headerAccessory,
	allowDelete = false,
	onDeleteTrack,
	showImportMenu = false,
	onImportTrack,
	isMultiSelectMode = false,
	selectedTracks = new Set(),
	onToggleSelection,
	toggleMultiSelectMode,
	onSelectAll,
	deleteSelectedTracks,
	exportSelectedTracks,
}: PlaylistTracksListProps) => {
	const defaultStyles = useDefaultStyles()
	const styles = useMemo(() => createStyles(defaultStyles), [defaultStyles])
	const artwork = usePlaylistArtwork(playlist)

	return (
		<TracksList
			id={generateTracksListId(playlist.title)}
			scrollEnabled={scrollEnabled}
			style={style}
			contentInsetAdjustmentBehavior={contentInsetAdjustmentBehavior}
			hideQueueControls={true}
			ListHeaderComponentStyle={styles.playlistHeaderContainer}
			ListHeaderComponent={
				<View>
					{headerAccessory}
					{visibleTracks === undefined && (
						<>
							<View style={styles.artworkImageContainer}>
								<Image
									contentFit="cover"
									cachePolicy="memory-disk"
									priority="high"
									recyclingKey={artwork.source.uri}
									source={artwork.source}
									placeholder={artwork.placeholder}
									onError={artwork.onError}
									style={styles.artworkImage}
								/>
							</View>

							<Text numberOfLines={1} style={styles.playlistNameText}>
								{playlist.title}
							</Text>

							<QueueControls
								style={{ paddingTop: 24 }}
								tracks={tracks}
								showImportMenu={showImportMenu}
								onImportTrack={onImportTrack}
								isMultiSelectMode={isMultiSelectMode}
								onSelectAll={onSelectAll}
								isAllSelected={selectedTracks.size === tracks.length}
								deleteSelectedTracks={deleteSelectedTracks}
								exportSelectedTracks={exportSelectedTracks}
							/>
						</>
					)}
				</View>
			}
			tracks={visibleTracks ?? tracks}
			playbackTracks={tracks}
			emptyMessage={emptyMessage}
			scrollResetKey={scrollResetKey}
			allowDelete={allowDelete}
			onDeleteTrack={onDeleteTrack}
			isMultiSelectMode={isMultiSelectMode}
			selectedTracks={selectedTracks}
			onToggleSelection={onToggleSelection}
			toggleMultiSelectMode={toggleMultiSelectMode}
		/>
	)
}

const createStyles = (defaultStyles: ReturnType<typeof useDefaultStyles>) =>
	StyleSheet.create({
	playlistHeaderContainer: {
		flex: 1,
		marginBottom: 32,
	},
	artworkImageContainer: {
		flexDirection: 'row',
		justifyContent: 'center',
		height: 300,
	},
	artworkImage: {
		width: '85%',
		height: '100%',
		borderRadius: 12,
	},
	playlistNameText: {
		...defaultStyles.text,
		marginTop: 22,
		textAlign: 'center',
		fontSize: fontSize.lg,
		fontWeight: '800',
	},
	})
