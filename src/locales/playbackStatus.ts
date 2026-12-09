import { nowLanguage } from '@/utils/i18n'

export function usePlaybackStatusText() {
	return nowLanguage.useValue()?.startsWith('en')
		? { resolving: 'Resolving audio source…', retrying: 'Resolving again, retry 1/1…', recoveryStopped: 'Automatic recovery stopped.', loading: 'Loading audio…', failed: 'Playback failed. Tap to resolve and retry.', paused: 'Paused', reasons: {
			copyright: 'Source reports a copyright restriction. Tap to retry.', timeout: 'Source request timed out. Tap to retry.',
			network: 'Network request failed. Tap to retry.', no_match: 'No strict same-song match found. Tap to retry.',
			no_source: 'No usable source. Import or enable a source.', unavailable: 'Track unavailable; cause unconfirmed. Tap to retry.',
			local_missing: 'Local file missing. Re-import or cache again.', invalid_source: 'Source returned no usable URL. Tap to retry.',
			source: 'Source script or service failed. Tap to retry.', native: 'Audio load or decode failed. Tap to retry.',
		} }
		: { resolving: '正在解析并获取音源…', retrying: '正在重新解析，重试 1/1…', recoveryStopped: '自动恢复已停止。', loading: '已获取音源，正在加载音频…', failed: '播放失败，点击重新解析并播放', paused: '已暂停', reasons: {
			copyright: '音源明确返回版权受限，点击重试', timeout: '音源请求超时，点击重试', network: '网络请求失败，点击重试',
			no_match: '未找到严格匹配的同一首歌曲，点击重试', no_source: '没有可用音源，请先导入或启用音源',
			unavailable: '歌曲暂不可用，原因未确认，点击重试', local_missing: '本地文件不存在，请重新导入或缓存',
			invalid_source: '音源未返回有效播放地址，点击重试', source: '音源脚本或服务异常，点击重试', native: '音频加载或解码失败，点击重试',
		} }
}
