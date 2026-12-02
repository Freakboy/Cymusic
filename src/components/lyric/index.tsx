import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native'
import type { FlatList as NativeFlatList, FlatListProps, LayoutChangeEvent } from 'react-native'

import { ThemeColors } from '@/constants/tokens'
import LyricManager from '@/helpers/lyricManager'
import myTrackPlayer, { lyricsStatusStore, nowLyricState, nowTranslationLyricState } from '@/helpers/trackPlayerIndex'
import { useThemeColors } from '@/hooks/useAppTheme'
import useDelayFalsy from '@/hooks/useDelayFalsy'
import PersistStatus from '@/store/PersistStatus'
import i18n from '@/locales/commentsFeature'
import delay from '@/utils/delay'
import { musicIsPaused } from '@/utils/trackUtils'
import { useIsPlaying } from '@rntp/player'
import { FlatList } from 'react-native-gesture-handler'
import rpx from '../../utils/rpx'
import LyricItemComponent from './lyricItem'
const LyricFlatList = FlatList as React.ForwardRefExoticComponent<
	FlatListProps<ILyric.IParsedLrcItem> & React.RefAttributes<NativeFlatList<ILyric.IParsedLrcItem>>
>
const ITEM_HEIGHT = rpx(92)
const AUTO_SCROLL_THROTTLE_MS = 900
const AUTO_SCROLL_MIN_INDEX_DELTA = 2
const LYRIC_VIEW_POSITION = 0.38

interface IItemHeights {
	[k: number]: number
}

function getLyricScrollIndex(lyrics: ILyric.IParsedLrc, current: ILyric.IParsedLrcItem | null) {
	const firstReadableIndex = Math.max(0, lyrics.findIndex(item => item.lrc.trim()))
	// Preview the first text through an intro's blank rows, without changing the
	// current/highlighted line or borrowing the next line during later pauses.
	return Math.max(firstReadableIndex, current?.index ?? -1)
}

interface IProps {
	onTurnPageClick?: () => void
}

const fontSizeMap = {
	0: rpx(24),
	1: rpx(30),
	2: rpx(36),
	3: rpx(42),
} as Record<number, number>

export default function Lyric(_props: IProps) {
	void _props
	const colors = useThemeColors()
	const styles = useMemo(() => createStyles(colors), [colors])
	// const lrcSource = {
	// 	rawLrc: nowLyricState.useValue() || '[00:00.00]暂无歌词',
	// } as ILyric.ILyricSource
	// const musicItem = myTrackPlayer.getCurrentMusic()
	// const parser = new LyricParser(lrcSource, musicItem, {})
	// const lyrics = parser.getLyric()
	// console.log('lyrics', lyrics)
	const lyricsStatus = lyricsStatusStore.useValue()
	const rawLyric = nowLyricState.useValue()
	const rawTranslation = nowTranslationLyricState.useValue()
	const currentMusic = myTrackPlayer.useCurrentMusic()
	useEffect(() => {
		void LyricManager.refreshLyric()
	}, [rawLyric, rawTranslation, currentMusic])
	const { meta, lyrics, translationLyrics } = LyricManager.useLyricState()
	// Raw lyrics arrive before the parser's passive refresh effect. That gap is
	// still loading, not an authoritative "not collected" response.
	const loading = lyricsStatus.status === 'loading' || (!!rawLyric?.trim() && lyrics.length === 0)
	// console.log('lyrics', lyrics)
	const currentLrcItem = LyricManager.useCurrentLyric()
	const showTranslation = PersistStatus.useValue('lyric.showTranslation', false) === true
	const displayMode = PersistStatus.useValue('lyric.displayMode') ?? (showTranslation ? 'bilingual' : 'original')
	const fontSizeKey = PersistStatus.useValue('lyric.detailFontSize', 1)
	const { width, fontScale } = useWindowDimensions()
	const fontSizeStyle = useMemo(
		() => ({
			fontSize: fontSizeMap[fontSizeKey!],
		}),
		[fontSizeKey],
	)

	const [draggingIndex, setDraggingIndex] = useDelayFalsy<number | undefined>(undefined, 2000)
	const playing = useIsPlaying()

	const listRef = useRef<NativeFlatList<ILyric.IParsedLrcItem> | null>(null)
	const [viewportHeight, setViewportHeight] = useState(0)
	const headerHeight = viewportHeight * LYRIC_VIEW_POSITION

	// 是否展示拖拽
	const dragShownRef = useRef(false)
	const dragRevisionRef = useRef(0)
	const draggingIndexRef = useRef(draggingIndex)
	useEffect(() => {
		draggingIndexRef.current = draggingIndex
	}, [draggingIndex])

	// 用来缓存高度
	const { key: layoutKey, heights: itemHeights } = useMemo(() => ({
		key: JSON.stringify([lyrics, translationLyrics, displayMode, fontSizeKey, width, fontScale]),
		heights: {} as IItemHeights,
	}), [lyrics, translationLyrics, displayMode, fontSizeKey, width, fontScale])
	const lastAutoScrollAtRef = useRef(0)
	const lastAutoScrollIndexRef = useRef(-1)

	const clampLyricIndex = useCallback((index: number, listLength: number) => {
		if (listLength <= 0) {
			return 0
		}
		return Math.min(Math.max(index, 0), listLength - 1)
	}, [])

	const scrollToLyricIndex = useCallback(
		(index: number, listLength: number, force = false, animated = true) => {
			if (!listRef.current || viewportHeight <= 0 || listLength <= 0 || dragShownRef.current || draggingIndexRef.current !== undefined) {
				return
			}
			const targetIndex = clampLyricIndex(index, listLength)
			const now = Date.now()
			const indexDelta = Math.abs(targetIndex - lastAutoScrollIndexRef.current)
			const shouldSkip =
				!force &&
				now - lastAutoScrollAtRef.current < AUTO_SCROLL_THROTTLE_MS &&
				indexDelta < AUTO_SCROLL_MIN_INDEX_DELTA
			if (shouldSkip) {
				return
			}

			listRef.current.scrollToIndex({
				index: targetIndex,
				viewPosition: LYRIC_VIEW_POSITION,
				animated,
			})
			lastAutoScrollAtRef.current = now
			lastAutoScrollIndexRef.current = targetIndex
		},
		[clampLyricIndex, viewportHeight],
	)

	// 滚到当前item
	const scrollToCurrentLrcItem = useCallback((animated = true) => {
		const lyricState = LyricManager.getLyricState()
		const lyricItems = lyricState.lyrics
		if (lyricItems.length === 0) {
			return
		}
		const currentLrcItem = LyricManager.getCurrentLyric()
		const targetIndex = getLyricScrollIndex(lyricItems, currentLrcItem)
		scrollToLyricIndex(targetIndex, lyricItems.length, true, animated)
	}, [scrollToLyricIndex])

	const alignAfterLayout = useCallback(() => {
		scrollToCurrentLrcItem(false)
	}, [scrollToCurrentLrcItem])

	const handleListLayout = useCallback((event: LayoutChangeEvent) => {
		const height = event.nativeEvent.layout.height
		if (height > 0) setViewportHeight(height)
	}, [])

	const handleLyricItemLayout = useCallback((index: number, height: number) => {
		if (itemHeights[index] === height) return
		itemHeights[index] = height
		const currentIndex = getLyricScrollIndex(lyrics, LyricManager.getCurrentLyric())
		if (index <= currentIndex) alignAfterLayout()
	}, [itemHeights, lyrics, alignAfterLayout])

	useEffect(() => {
		alignAfterLayout()
	}, [alignAfterLayout, layoutKey])

	useEffect(() => {
		// 暂停且拖拽才返回
		if (
			lyrics.length === 0 ||
			draggingIndex !== undefined ||
			(draggingIndex === undefined && musicIsPaused(playing)) ||
			lyrics[lyrics.length - 1].time < 1
		) {
			return
		}
		const targetIndex = getLyricScrollIndex(lyrics, currentLrcItem)
		scrollToLyricIndex(targetIndex, lyrics.length)
	}, [currentLrcItem, lyrics, draggingIndex, playing, scrollToLyricIndex])

	const getItemLayout = useCallback((_: unknown, index: number) => {
		let offset = headerHeight
		for (let i = 0; i < index; i++) {
			offset += itemHeights[i] ?? ITEM_HEIGHT
		}
		const length = itemHeights[index] ?? ITEM_HEIGHT
		return {
			length,
			offset,
			index,
		}
	}, [itemHeights, headerHeight])

	const onScrollBeginDrag = useCallback(() => {
		dragShownRef.current = true
		dragRevisionRef.current++
	}, [])

	const onScrollEndDrag = useCallback(async () => {
		if (draggingIndex !== undefined) {
			setDraggingIndex(undefined)
		}
		dragShownRef.current = false
		if (draggingIndex === undefined && !musicIsPaused(playing)) scrollToCurrentLrcItem()
	}, [draggingIndex, setDraggingIndex, playing, scrollToCurrentLrcItem])

	const onScroll = useCallback((e: any) => {
		if (dragShownRef.current) {
			const offset = e.nativeEvent.contentOffset.y + e.nativeEvent.layoutMeasurement.height / 2

			let height = headerHeight
			if (offset <= height) {
				setDraggingIndex(0)
				return
			}
			for (let i = 0; i < lyrics.length; ++i) {
				height += itemHeights[i] ?? ITEM_HEIGHT
				if (height > offset) {
					setDraggingIndex(i)
					return
				}
			}
		}
	}, [lyrics.length, setDraggingIndex, itemHeights, headerHeight])

	const handleLyricItemPress = useCallback(
		async (index: number) => {
			if (index >= 0 && index < lyrics.length) {
				const time = lyrics[index].time + +(meta?.offset ?? 0)
				if (time !== undefined && !isNaN(time)) {
					myTrackPlayer.seekTo(time)
					await myTrackPlayer.play()
				}
			}
		},
		[lyrics, meta?.offset],
	)

	const listHeader = useMemo(() => <View style={{ height: headerHeight }} />, [headerHeight])
	const listFooter = useMemo(() => <View style={{ height: viewportHeight - headerHeight }} />, [viewportHeight, headerHeight])

	const translationsByLine = useMemo(() => {
		let translationIndex = 0
		return lyrics.map((item, index) => {
			if (!translationLyrics?.length) return undefined
			while (translationIndex + 1 < translationLyrics.length &&
				Math.abs(translationLyrics[translationIndex + 1].time - item.time) <=
				Math.abs(translationLyrics[translationIndex].time - item.time)) {
				++translationIndex
			}
			const entry = translationLyrics[translationIndex]
			const distance = Math.abs(entry.time - item.time)
			// Allow timestamp rounding, but do not borrow a neighbouring line's translation.
			if (distance > 0.25 ||
				(index > 0 && Math.abs(lyrics[index - 1].time - entry.time) < distance) ||
				(index + 1 < lyrics.length && Math.abs(lyrics[index + 1].time - entry.time) < distance)) {
				return undefined
			}
			return entry.lrc
		})
	}, [lyrics, translationLyrics])

	const renderLyricItem = useCallback(({ item, index }: { item: ILyric.IParsedLrcItem; index: number }) => {
		const translation = translationsByLine[index]
		return (
			<LyricItemComponent
				index={index}
				text={displayMode === 'translation' && translation ? translation : item.lrc}
				translation={displayMode === 'bilingual' ? translation : undefined}
				fontSize={fontSizeStyle.fontSize}
				onLayout={handleLyricItemLayout}
				light={draggingIndex === index}
				highlight={currentLrcItem?.index === index}
				onPress={() => handleLyricItemPress(index)}
			/>
		)
	}, [fontSizeStyle.fontSize, handleLyricItemLayout, draggingIndex, currentLrcItem?.index, handleLyricItemPress, displayMode, translationsByLine])

	return (
		<>
			<View style={styles.fwflex1}>
				{rawLyric?.trim() && lyrics?.length ? (
					<LyricFlatList
						key={layoutKey}
						ref={(_) => {
							listRef.current = _
						}}
						viewabilityConfig={{
							itemVisiblePercentThreshold: 100,
						}}
						onLayout={handleListLayout}
						onContentSizeChange={alignAfterLayout}
						onScrollToIndexFailed={() => {
							if (dragShownRef.current) return
							const list = listRef.current
							const dragRevision = dragRevisionRef.current
							delay(120).then(() => {
								if (list && listRef.current === list && dragRevisionRef.current === dragRevision) alignAfterLayout()
							})
						}}
						fadingEdgeLength={120}
						ListHeaderComponent={listHeader}
						ListFooterComponent={listFooter}
						onScrollBeginDrag={onScrollBeginDrag}
						onScrollEndDrag={onScrollEndDrag}
						onMomentumScrollEnd={onScrollEndDrag}
						onScroll={onScroll}
						scrollEventThrottle={32}
						style={styles.wrapper}
						data={lyrics}
						initialNumToRender={30}
						overScrollMode="never"
						extraData={currentLrcItem?.index ?? -1}
						getItemLayout={getItemLayout}
						renderItem={renderLyricItem}
					/>
				) : (
					<View style={styles.fullCenter}>
						{loading && <ActivityIndicator size="large" color={colors.loading} />}
						<Text style={[styles.white, fontSizeStyle]}>{i18n.t(`commentsFeature.${loading ? 'lyricsLoading' : lyricsStatus.status === 'instrumental' ? 'lyricsInstrumental' : lyricsStatus.status === 'error' ? 'lyricsFailed' : 'lyricsUnavailable'}`)}</Text>
						{!loading && lyricsStatus.status === 'error' && lyricsStatus.retryable && (
							<Pressable accessibilityRole="button" onPress={async () => {
								await myTrackPlayer.retryCurrentLyrics()
							}}>
								<Text style={styles.searchLyric}>{i18n.t('commentsFeature.retry')}</Text>
							</Pressable>
						)}
					</View>
				)}
			</View>
		</>
	)
}

const createStyles = (colors: ThemeColors) =>
	StyleSheet.create({
	wrapper: {
		width: '100%',
		marginVertical: rpx(48),
		flex: 1,
	},
	fwflex1: {
		width: '100%',
		flex: 1,
	},
	white: {
		color: colors.text,
	},
	lyricMeta: {
		position: 'absolute',
		width: '100%',
		flexDirection: 'row',
		justifyContent: 'center',
		alignItems: 'center',
		left: 0,
		paddingHorizontal: rpx(48),
		bottom: rpx(48),
	},
	lyricMetaText: {
		color: colors.text,
		opacity: 0.8,
		maxWidth: '80%',
	},
	linkText: {
		color: colors.primary,
		textDecorationLine: 'underline',
	},
	fullCenter: {
		width: '100%',
		flex: 1,
		justifyContent: 'center',
		alignItems: 'center',
	},

	singleLine: {
		width: '67%',
		height: 1,
		backgroundColor: colors.separator,
		opacity: 0.4,
	},
	playIcon: {
		width: rpx(90),
		textAlign: 'right',
		color: colors.text,
	},
	searchLyric: {
		width: rpx(180),
		marginTop: rpx(14),
		paddingVertical: rpx(10),
		textAlign: 'center',
		alignSelf: 'center',
		color: colors.primary,
		textDecorationLine: 'underline',
	},
	})
