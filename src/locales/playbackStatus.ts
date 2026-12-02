import { nowLanguage } from '@/utils/i18n'

export function usePlaybackStatusText() {
	return nowLanguage.useValue()?.startsWith('en')
		? { resolving: 'Resolving audio source…', loading: 'Loading audio…', failed: 'Playback failed. Tap to resolve and retry.', paused: 'Paused' }
		: { resolving: '正在解析并获取音源…', loading: '已获取音源，正在加载音频…', failed: '播放失败，点击重新解析并播放', paused: '已暂停' }
}
