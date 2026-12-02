import { Image } from 'expo-image'

// Share the decode budget between explicit refresh and bounded playlist-head recovery.
// A JS timeout must not release a slot still occupied by a native image request.
let running = 0
const waiting: (() => void)[] = []
export function verifyArtworkImage(uri: string, active: () => boolean): Promise<boolean> {
	return new Promise(resolve => {
		if (waiting.length >= 32 || !active()) { resolve(false); return }
		let expired = false
		const timer = setTimeout(() => { expired = true; resolve(false) }, 8000)
		const run = () => {
			if (expired || !active()) { clearTimeout(timer); resolve(false); waiting.shift()?.(); return }
			running++
			void (async () => {
				try {
					const image = await Image.loadAsync(uri, { maxWidth: 512, maxHeight: 512 })
					try { resolve(!expired && active() && image.width > 0 && image.height > 0) }
					finally { image.release() }
				} catch { resolve(false) }
				finally {
					clearTimeout(timer)
					running--
					waiting.shift()?.()
				}
			})()
		}
		if (running < 2) run()
		else waiting.push(run)
	})
}
