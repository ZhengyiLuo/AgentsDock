import { requireNativeModule, requireNativeViewManager } from 'expo-modules-core'
import type { NativeSyntheticEvent, ViewProps } from 'react-native'
import type { UploadRef } from '../types'
import type { ClipboardImageBatch, ComposerImagePasteProps } from './ComposerImagePaste'

const Receiver = requireNativeViewManager<ViewProps & {
  enabled: boolean
  onImagePaste: (event: NativeSyntheticEvent<UploadRef | { error: string } | { preparing: boolean }>) => void
}>('AgentsDockImagePaste')

export function ComposerImagePaste({ children, enabled, onPreparing, onImagePaste, onError }: ComposerImagePasteProps) {
  return <Receiver enabled={enabled} onImagePaste={({ nativeEvent }) => {
    if ('preparing' in nativeEvent) onPreparing(nativeEvent.preparing)
    else if ('error' in nativeEvent) onError(nativeEvent.error)
    else onImagePaste(nativeEvent)
  }}>{children}</Receiver>
}

export function readClipboardImages(title: string): Promise<ClipboardImageBatch> {
  return requireNativeModule<{ readImages: (title: string) => Promise<ClipboardImageBatch> }>('AgentsDockImagePaste').readImages(title)
}
