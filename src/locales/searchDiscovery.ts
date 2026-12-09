import { nowLanguage } from '@/utils/i18n'

export function useSearchDiscoveryText() {
	return nowLanguage.useValue()?.startsWith('zh')
		? {
				songs: '热门歌曲 · QQ音乐热歌榜',
				artists: '热门歌手 · QQ音乐',
				albums: '新碟推荐 · 内地新碟',
				playlists: '热门歌单 · 按热度排序',
				error: '加载失败，请重试。',
				retry: '重试',
				refresh: '刷新',
				more: { artists: '加载更多歌手', albums: '加载更多专辑', playlists: '加载更多歌单' },
				end: { artists: '没有更多歌手了', albums: '没有更多专辑了', playlists: '没有更多歌单了' },
				failed: '播放失败',
			}
		: {
				songs: 'Popular songs · QQ Music Hot Songs chart',
				artists: 'Popular artists · QQ Music',
				albums: 'New releases · Mainland China',
				playlists: 'Popular playlists · by popularity',
				error: 'Could not load. Please retry.',
				retry: 'Retry',
				refresh: 'Refresh',
				more: {
					artists: 'Load more artists',
					albums: 'Load more albums',
					playlists: 'Load more playlists',
				},
				end: {
					artists: 'No more artists',
					albums: 'No more albums',
					playlists: 'No more playlists',
				},
				failed: 'Playback failed',
			}
}
