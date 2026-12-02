export type PlaybackFailureKind = 'copyright' | 'timeout' | 'network' | 'no_match' | 'no_source' |
	'unavailable' | 'local_missing' | 'invalid_source' | 'source' | 'native'
export type SourceAttemptFailure = {
	stage: 'load' | 'match' | 'url'
	platform: string
	quality?: string
	kind: PlaybackFailureKind
}

const descriptions: Record<PlaybackFailureKind, string> = {
	copyright: '音源明确返回版权受限', timeout: '请求超时', network: '网络请求失败',
	no_match: '未找到严格匹配的同一首歌曲', no_source: '没有可用音源，请先导入或启用音源',
	unavailable: '歌曲暂不可用，原因未确认', local_missing: '本地文件不存在',
	invalid_source: '音源未返回有效播放地址', source: '音源脚本或服务异常', native: '音频加载或解码失败',
}

export class SourceResolutionError extends Error {
	readonly attempts: SourceAttemptFailure[]
	constructor(readonly kind: PlaybackFailureKind, attempts: SourceAttemptFailure[] = []) {
		super(`无法获取可播放音源：${descriptions[kind]}`)
		this.name = 'SourceResolutionError'
		// No provider messages/URLs/headers: these may contain signed URLs or credentials.
		this.attempts = attempts.slice(0, 64)
	}
}

/** Only explicit, unambiguous provider signals qualify; HTTP status is never copyright proof. */
export function sourceFailureKind(error: unknown, allowCopyright = true): PlaybackFailureKind {
	if (error instanceof SourceResolutionError) return error.kind
	const value = error as { code?: unknown; message?: unknown } | null
	const code = typeof value?.code === 'string' ? value.code.toUpperCase() : ''
	const message = (typeof error === 'string' ? error : typeof value?.message === 'string' ? value.message : '').trim()
	if (allowCopyright && (/^(NO_COPYRIGHT|COPYRIGHT_RESTRICTED|COPYRIGHT_UNAVAILABLE)$/.test(code) ||
		/^(NO_COPYRIGHT|COPYRIGHT_RESTRICTED|COPYRIGHT_UNAVAILABLE|(?:该歌曲|歌曲)?(?:暂无版权|没有版权|无版权|版权受限)|(?:该歌曲|歌曲)?因版权原因(?:无法播放|不可播放))[。.!！]?$/i.test(message))) return 'copyright'
	if (/timeout|timed.?out|超时/i.test(`${code} ${message}`)) return 'timeout'
	if (/network|ECONN|ENOTFOUND|EAI_AGAIN|网络|Failed to fetch/i.test(`${code} ${message}`)) return 'network'
	if (/MATCH_NOT_FOUND|MATCH_AMBIGUOUS|NO_MATCH|NOT_SAME_SONG/.test(message)) return 'no_match'
	if (message === '请先导入音源') return 'no_source'
	if (message === '歌曲不可用') return 'unavailable'
	if (message === '本地文件不存在，请重新缓存或导入') return 'local_missing'
	if (/INVALID_SOURCE|invalid musicUrl/i.test(message)) return 'invalid_source'
	return 'source'
}

/** One uncertain attempt is enough to withhold whole-song copyright classification. */
export function resolutionFailure(attempts: SourceAttemptFailure[]): SourceResolutionError {
	const kind = attempts.length && attempts.every(attempt => attempt.stage === 'url' && attempt.kind === 'copyright')
		? 'copyright' : (['timeout', 'network', 'source', 'invalid_source', 'no_match'] as const)
			.find(kind => attempts.some(attempt => attempt.kind === kind)) ?? 'no_source'
	return new SourceResolutionError(kind, attempts)
}
