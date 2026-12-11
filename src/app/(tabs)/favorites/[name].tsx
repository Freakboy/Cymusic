import { PlaylistTracksList } from '@/components/PlaylistTracksList'
import { screenPadding } from '@/constants/tokens'
import myTrackPlayer, { playListsStore } from '@/helpers/trackPlayerIndex'
import { Playlist } from '@/helpers/types'
import { filterPlaylistTracks } from '@/helpers/filter'
import { usePlaylistFeatureText } from '@/locales/playlistFeature'

import { useDefaultStyles } from '@/styles'
import { Redirect, router, useLocalSearchParams } from 'expo-router'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Alert, Pressable, Text, TextInput, TouchableOpacity, View } from 'react-native'
import type { Track } from '@/player/types'
import { refreshRemotePlaylist } from '@/helpers/remotePlaylistStore'
import { getPlaylistReference, remotePlaylistId } from '@/helpers/userApi/remotePlaylist'
import { useThemeColors } from '@/hooks/useAppTheme'

const PlaylistScreen = () => {
	const defaultStyles = useDefaultStyles()
	const colors = useThemeColors()
	const text = usePlaylistFeatureText()
	const [refreshing, setRefreshing] = useState(false)
	const [refreshError, setRefreshError] = useState('')
	const busy = useRef(false)
	const migratedPlaylistId = useRef<string | null>(null)
	const mounted = useRef(true)
	useEffect(() => {
		mounted.current = true
		return () => { mounted.current = false }
	}, [])
	const { name: playlistID } = useLocalSearchParams<{ name: string }>()
	const [search, setSearch] = useState({ playlistID, value: '' })
	const query = search.playlistID === playlistID ? search.value : ''
	const searching = !!query.trim()
	useEffect(() => {
		setSearch((current) => current.playlistID === playlistID ? current : { playlistID, value: '' })
	}, [playlistID])
	const playlists = playListsStore.useValue() as Playlist[] | null

	const playlist = useMemo(() => {
		return playlists?.find((p) => p.id === playlistID)
			?? playlists?.find((p) => p.id === migratedPlaylistId.current)
	}, [playlistID, playlists])

	const songs = useMemo(() => {
		return playlist?.songs || []
	}, [playlist])
	const filteredSongs = useMemo(() => filterPlaylistTracks(songs, query), [songs, query])

	const handleDeleteTrack = useCallback(
		(_trackId: string, track: Track) => {
			myTrackPlayer.deleteSongFromStoredPlayList(playlist as Playlist, track as IMusic.IMusicItem)
		},
		[playlist],
	)
	const handleRefresh = async () => {
		if (busy.current) return
		busy.current = true
		setRefreshing(true)
		setRefreshError('')
		try {
			const reference = playlist && getPlaylistReference(playlist)
			migratedPlaylistId.current = reference ? remotePlaylistId(reference) : null
			const result = await refreshRemotePlaylist(playlist?.id ?? playlistID)
			if (mounted.current && result.id !== playlistID) router.replace({ pathname: '/(tabs)/favorites/[name]', params: { name: result.id } })
		} catch (error) {
			const message = error instanceof Error ? error.message : '刷新失败，请重试'
			if (mounted.current) {
				setRefreshError(message)
				Alert.alert('刷新失败', message)
			}
		} finally {
			busy.current = false
			if (mounted.current) setRefreshing(false)
		}
	}

	if (!playlist) {
		console.warn(`Playlist ${playlistID} was not found!`)
		return <Redirect href={'/(tabs)/favorites'} />
	}

	return (
		<View style={defaultStyles.container}>
			<View style={{ paddingHorizontal: screenPadding.horizontal, paddingVertical: 8, gap: 8 }}>
				<View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
					<TextInput
						value={query}
						onChangeText={(value) => setSearch({ playlistID, value })}
						placeholder={text.searchSongs}
						accessibilityLabel={text.searchSongs}
						placeholderTextColor={colors.placeholder}
						autoCapitalize="none"
						autoCorrect={false}
						returnKeyType="search"
						style={{
							flex: 1,
							minHeight: 44,
							borderRadius: 8,
							paddingHorizontal: 12,
							fontSize: 16,
							color: colors.text,
							backgroundColor: colors.surfaceMuted,
						}}
					/>
					{query.length > 0 && (
						<Pressable
							onPress={() => setSearch({ playlistID, value: '' })}
							accessibilityRole="button"
							accessibilityLabel={text.clearSearch}
							style={{ minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' }}
						>
							<Text style={{ color: colors.primary }}>{text.clearSearch}</Text>
						</Pressable>
					)}
				</View>
				{searching && (
					<Text style={{ color: colors.textMuted }}>
						{text.searchResults.replace('{count}', String(filteredSongs.length)).replace('{total}', String(songs.length))}
					</Text>
				)}
			</View>
			<PlaylistTracksList
				playlist={playlist as Playlist}
				tracks={songs as Track[]}
				visibleTracks={searching ? filteredSongs as Track[] : undefined}
				emptyMessage={searching ? text.noSearchResults : undefined}
				scrollResetKey={JSON.stringify([playlistID, query])}
				allowDelete={true}
				onDeleteTrack={handleDeleteTrack}
				scrollEnabled={true}
				contentInsetAdjustmentBehavior="automatic"
				style={{ flex: 1, paddingHorizontal: screenPadding.horizontal }}
				headerAccessory={
					<>
						{getPlaylistReference(playlist) && (
							<TouchableOpacity
								disabled={refreshing}
								onPress={handleRefresh}
								accessibilityRole="button"
								style={{ padding: 16, alignItems: 'center', flexDirection: 'row', gap: 8 }}
							>
								{refreshing && <ActivityIndicator color={colors.primary} />}
								<Text style={{ color: colors.primary }}>
									{refreshing ? '正在刷新...' : '刷新远端歌单'}
								</Text>
							</TouchableOpacity>
						)}
						{Boolean(refreshError) && <Text style={{ color: colors.error }}>{refreshError}</Text>}
					</>
				}
			/>
		</View>
	)
}

export default PlaylistScreen
