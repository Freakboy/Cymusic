import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import { PlaybackState, useIsPlaying, usePlaybackState } from '@rntp/player'
import myTrackPlayer, { playbackFailureStore, playbackFailureReasonStore, playbackIntentStore, trackSourceLoadingStore } from '@/helpers/trackPlayerIndex'
import { useThemeColors } from '@/hooks/useAppTheme'
import { usePlaybackStatusText } from '@/locales/playbackStatus'

export function PlaybackStatus() {
	const text = usePlaybackStatusText(), colors = useThemeColors()
	const failed = playbackFailureStore.useValue()
	const reason = playbackFailureReasonStore.useValue()
	const pending = trackSourceLoadingStore.useValue() !== null
	const intent = playbackIntentStore.useValue()
	const playing = useIsPlaying(), state = usePlaybackState()
	const loading = intent === 'play' && !failed && (pending || !playing || state === PlaybackState.Buffering)
	const message = failed ? (reason ? text.reasons?.[reason] : undefined) ?? text.failed : loading ? pending ? text.resolving : text.loading : intent !== 'play' ? text.paused : ''
	return <View style={{ minHeight: 32, justifyContent: 'center' }}>
		{loading && <ActivityIndicator size="small" color={colors.primary} />}
		{message ? <Pressable accessibilityRole={failed ? 'button' : undefined} disabled={!failed}
			onPress={() => void myTrackPlayer.retryCurrentTrack()} style={{ minHeight: 32, justifyContent: 'center' }}>
			<Text accessibilityLiveRegion="polite" style={{ color: failed ? colors.error : colors.textMuted, textAlign: 'center', fontSize: 12 }}>{message}</Text>
		</Pressable> : null}
	</View>
}
