import TracksListItem from '@/components/TracksListItem'
import { unknownTrackImageUri } from '@/constants/images'
import myTrackPlayer from '@/helpers/trackPlayerIndex'
import { useQueue } from '@/store/queue'
import { useUtilsStyles } from '@/styles'
import { isSameMediaItem } from '@/utils/mediaItem'
import { FlashList, FlashListProps, FlashListRef } from '@shopify/flash-list'
import { router } from 'expo-router'
import React, { useCallback, useEffect, useMemo, useRef } from 'react'
import { StyleProp, Text, View, ViewStyle } from 'react-native'
import { Image } from 'expo-image'
import type { Track } from '@/player/types'
import { useIsPlaying } from '@rntp/player'
import { QueueControls } from './QueueControls'
export type TracksListProps = {
	id: string
	tracks: Track[]
	/** Keep the complete playlist for playback when the displayed rows are filtered. */
	playbackTracks?: Track[]
	emptyMessage?: string
	scrollResetKey?: string
	scrollEnabled?: boolean
	style?: FlashListProps<Track>['style']
	contentInsetAdjustmentBehavior?: FlashListProps<Track>['contentInsetAdjustmentBehavior']
	hideQueueControls?: boolean
	ListHeaderComponent?: React.ReactNode
	ListHeaderComponentStyle?: StyleProp<ViewStyle>
	isSinger?: boolean
	allowDelete?: boolean
	onDeleteTrack?: (trackId: string, track: Track) => void
	isMultiSelectMode?: boolean
	selectedTracks?: Set<string>
	onToggleSelection?: (trackId: string) => void
	toggleMultiSelectMode?: () => void
	numsToPlay?: number
}

const EMPTY_SET = new Set<string>()

export const TracksList = React.memo(
	({
		id,
		tracks,
		playbackTracks = tracks,
		emptyMessage = 'No songs found',
		scrollResetKey,
		scrollEnabled = true,
		style,
		contentInsetAdjustmentBehavior,
		hideQueueControls = false,
		ListHeaderComponent,
		ListHeaderComponentStyle,
		isSinger = false,
		allowDelete = false,
		isMultiSelectMode = false,
		onDeleteTrack,
		selectedTracks = EMPTY_SET,
		onToggleSelection,
		toggleMultiSelectMode,
		numsToPlay,
	}: TracksListProps) => {
		const utilsStyles = useUtilsStyles()
		const { activeQueueId, setActiveQueueId } = useQueue()
		const currentMusic = myTrackPlayer.useCurrentMusic()
		const playing = useIsPlaying()
		const listRef = useRef<FlashListRef<Track>>(null)
		useEffect(() => {
			if (scrollResetKey !== undefined)
				listRef.current?.scrollToOffset({ offset: 0, animated: false })
		}, [scrollResetKey])

		const ItemDivider = useCallback(
			() => <View style={{ ...utilsStyles.itemSeparator, marginVertical: 9, marginLeft: 60 }} />,
			[utilsStyles],
		)
		const emptyListComponent = useMemo(
			() => (
				<View>
					<Text style={utilsStyles.emptyContentText}>{emptyMessage}</Text>
					<Image
						contentFit="cover"
						cachePolicy="memory-disk"
						priority="normal"
						source={{ uri: unknownTrackImageUri }}
						style={utilsStyles.emptyContentImage}
					/>
				</View>
			),
			[utilsStyles, emptyMessage],
		)

		const handleTrackSelect = useCallback(
			async (selectedTrack: Track) => {
				const isCurrentTrack = isSameMediaItem(
					selectedTrack as IMusic.IMusicItem,
					currentMusic as IMusic.IMusicItem | null | undefined,
				)
				if (isCurrentTrack) {
					if (myTrackPlayer.isCurrentTrackRetryable()) await myTrackPlayer.retryCurrentTrack()
					router.navigate('/player')
					return
				}
				const isChangingQueue = id !== activeQueueId
				if (isChangingQueue) {
					await myTrackPlayer.playWithReplacePlayList(
						selectedTrack as IMusic.IMusicItem,
						(numsToPlay ? playbackTracks.slice(0, numsToPlay) : playbackTracks) as IMusic.IMusicItem[],
					)
					setActiveQueueId(id)
				} else {
					await myTrackPlayer.playWithReplacePlayList(
						selectedTrack as IMusic.IMusicItem,
						playbackTracks as IMusic.IMusicItem[],
					)
				}
			},
			[id, activeQueueId, playbackTracks, setActiveQueueId, currentMusic, numsToPlay],
		)

		const renderItem = useCallback(
			({ item: track }: { item: Track }) => {
				const isActiveTrack = isSameMediaItem(
					track as IMusic.IMusicItem,
					currentMusic as IMusic.IMusicItem | null | undefined,
				)
				return (
					<TracksListItem
						track={track}
						onTrackSelect={handleTrackSelect}
						isActiveTrack={isActiveTrack}
						isPlaying={isActiveTrack && !!playing}
						isSinger={isSinger}
						allowDelete={allowDelete}
						onDeleteTrack={onDeleteTrack ? (trackId) => onDeleteTrack(trackId, track) : undefined}
						isMultiSelectMode={isMultiSelectMode}
						onToggleSelection={onToggleSelection}
						selectedTracks={selectedTracks}
						toggleMultiSelectMode={toggleMultiSelectMode}
					/>
				)
			},
			[
				handleTrackSelect,
				currentMusic,
				playing,
				isSinger,
				allowDelete,
				onDeleteTrack,
				isMultiSelectMode,
				onToggleSelection,
				selectedTracks,
				toggleMultiSelectMode,
			],
		)

		const queueControlsHeader = useMemo(
			() =>
				!hideQueueControls ? (
					<QueueControls
						tracks={numsToPlay ? playbackTracks.slice(0, numsToPlay) : playbackTracks}
						style={{ paddingBottom: 20 }}
					/>
				) : undefined,
			[hideQueueControls, playbackTracks, numsToPlay],
		)

		const combinedListHeader = useMemo(() => {
			if (!ListHeaderComponent && !queueControlsHeader) {
				return undefined
			}

			return (
				<View style={ListHeaderComponentStyle}>
					{ListHeaderComponent}
					{queueControlsHeader}
				</View>
			)
		}, [ListHeaderComponent, ListHeaderComponentStyle, queueControlsHeader])

		const listExtraData = useMemo(
			() => ({
				currentTrackId: currentMusic?.id ?? null,
				currentTrackPlatform: currentMusic?.platform ?? null,
				playing,
				isMultiSelectMode,
				selectedTrackIds: Array.from(selectedTracks),
			}),
			[currentMusic?.id, currentMusic?.platform, playing, isMultiSelectMode, selectedTracks],
		)

		const keyExtractor = useCallback((item: Track) => JSON.stringify([item.platform ?? null, item.id]), [])

		return (
			<FlashList
				ref={listRef}
				style={style}
				contentInsetAdjustmentBehavior={contentInsetAdjustmentBehavior}
				data={tracks}
				keyboardShouldPersistTaps="handled"
				keyboardDismissMode="on-drag"
				extraData={listExtraData}
				scrollEnabled={scrollEnabled}
				contentContainerStyle={{ paddingTop: 10, paddingBottom: 128 }}
				ListHeaderComponent={combinedListHeader}
				ListFooterComponent={ItemDivider}
				ItemSeparatorComponent={ItemDivider}
				ListEmptyComponent={emptyListComponent}
				renderItem={renderItem}
				keyExtractor={keyExtractor}
				maintainVisibleContentPosition={{ disabled: true }}
			/>
		)
	},
)
