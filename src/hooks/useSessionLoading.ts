import { useEffect, useRef } from 'react'
import { listen } from '@tauri-apps/api/event'
import { useSessionStore } from '@/store/session'

/** Opens the latest session at start and every new file as it is written.
 *  Lives above the layouts, so switching between them loads nothing again. */
export function useSessionLoading() {
  const { loadLatest, loadFiles, autoLoad } = useSessionStore()
  const autoLoadRef = useRef(autoLoad)
  useEffect(() => { autoLoadRef.current = autoLoad }, [autoLoad])

  useEffect(() => {
    loadLatest()
  }, [])

  useEffect(() => {
    let unlisten: (() => void) | undefined
    listen<string>('new-ibt-file', (event) => {
      if (autoLoadRef.current) loadFiles([event.payload])
    }).then(fn => { unlisten = fn })
    return () => { unlisten?.() }
  }, [])
}
