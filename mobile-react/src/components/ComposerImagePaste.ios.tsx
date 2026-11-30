import { requireNativeModule, requireNativeViewManager } from 'expo-modules-core'
import type { NativeSyntheticEvent, ViewProps } from 'react-native'
import type { UploadRef } from '../types'
import type { ComposerImagePasteProps } from './ComposerImagePaste'

const Receiver = requireNativeViewManager<ViewProps & {
  enabled: boolean
  onImagePaste: (event: NativeSyntheticEvent<UploadRef | { error: string }>) => void
}>('AgentsDockImagePaste')

export function ComposerImagePaste({ children, enabled, onImagePaste, onError }: ComposerImagePasteProps) {
  return <Receiver enabled={enabled} onImagePaste={({ nativeEvent }) => {
    if ('error' in nativeEvent) onError(nativeEvent.error)
    else onImagePaste(nativeEvent)
  }}>{children}</Receiver>
}

export function readClipboardImages(): Promise<UploadRef[]> {
  return requireNativeModule<{ readImages: () => Promise<UploadRef[]> }>('AgentsDockImagePaste').readImages()
}
