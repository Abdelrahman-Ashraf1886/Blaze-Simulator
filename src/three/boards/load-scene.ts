import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { boardModelUrl } from './index'

const scenes = new Map<string, ReturnType<GLTFLoader['loadAsync']>>()

export function loadLibraryScene(id: string) {
  let scene = scenes.get(id)
  if (!scene) {
    scene = boardModelUrl(id).then((url) => new GLTFLoader().loadAsync(url))
    scenes.set(id, scene)
  }
  return scene
}

