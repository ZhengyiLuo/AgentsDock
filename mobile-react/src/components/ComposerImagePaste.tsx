import type { ReactNode } from 'react'
import type { UploadRef } from '../types'

export interface ComposerImagePasteProps {
  children: ReactNode
  enabled: boolean
  onPreparing: (started: boolean) => void
  onImagePaste: (file: UploadRef) => void
  onError: (message: string) => void
}

export function ComposerImagePaste({ children }: ComposerImagePasteProps) {
  return <>{children}</>
}

export async function readClipboardImages(): Promise<UploadRef[]> {
  const Clipboard = await import('expo-clipboard')
  const FileSystem = await import('expo-file-system/legacy')
  const image = await Clipboard.getImageAsync({ format: 'png' })
  if (!image) return []
  if (!FileSystem.cacheDirectory) throw new Error('The image cache is unavailable.')
  const base64 = image.data.slice(image.data.indexOf(',') + 1)
  const uri = FileSystem.cacheDirectory + 'pasted-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.png'
  await FileSystem.writeAsStringAsync(uri, base64, { encoding: FileSystem.EncodingType.Base64 })
  return [{ uri, name: 'Pasted image.png', type: 'image/png' }]
}
