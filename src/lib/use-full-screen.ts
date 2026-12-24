import { useSyncExternalStore } from 'react'

function subscribe(onChange: () => void) {
  document.addEventListener('fullscreenchange', onChange)
  return () => document.removeEventListener('fullscreenchange', onChange)
}

const isFullScreen = () => !!document.fullscreenElement

async function enter() {
  await document.documentElement.requestFullscreen()
}

async function exit() {
  if (isFullScreen()) await document.exitFullscreen()
}

function toggle() {
  return isFullScreen() ? exit() : enter()
}

export function useFullScreen() {
  const fullScreen = useSyncExternalStore(subscribe, isFullScreen, () => false)
  return { fullScreen, enter, exit, toggle }
}
