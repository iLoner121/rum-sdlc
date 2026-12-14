import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { parseRoute } from './router.js'

// Late documents may increase the available height. User scrolling always wins.
function restore(y: number) {
  const events = new AbortController()
  const main = document.querySelector('main')!
  const observer = new ResizeObserver(attempt)
  const timer = setTimeout(stop, 3000)
  function stop() {
    observer.disconnect()
    clearTimeout(timer)
    events.abort()
  }
  function attempt() {
    window.scrollTo(0, y)
    if (Math.abs(window.scrollY - y) < 2) stop()
  }
  for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown']) {
    window.addEventListener(type, stop, {signal: events.signal, passive: true})
  }
  observer.observe(main)
  attempt()
  return stop
}

export function useRoute(initialHash?: string) {
  const [route, setRoute] = useState(() => parseRoute(initialHash ?? globalThis.location?.hash ?? ''))
  const positions = useRef(new Map<string, number>())
  const previous = useRef(route)
  useEffect(() => {
    const original = history.scrollRestoration
    history.scrollRestoration = 'manual'
    function change() {
      const next = parseRoute(location.hash)
      positions.current.set(previous.current.hash, window.scrollY)
      setRoute(next)
    }
    window.addEventListener('hashchange', change)
    return () => {
      history.scrollRestoration = original
      window.removeEventListener('hashchange', change)
    }
  }, [])
  useLayoutEffect(() => {
    const prev = previous.current
    previous.current = route
    if (prev.hash !== route.hash && prev.hash.split('?')[0] === route.hash.split('?')[0]) {
      // Keep filters and pagination in view when only query parameters change.
      return
    }
    if (prev !== route) document.querySelector('main')?.focus({preventScroll: true})
    return restore(positions.current.get(route.hash) ?? 0)
  }, [route])
  return route
}
