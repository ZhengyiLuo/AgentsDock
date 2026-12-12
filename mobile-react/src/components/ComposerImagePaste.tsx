import type { ReactNode, RefObject } from 'react'
import type { UploadRef } from '../types'

export interface ClipboardImageBatch {
  files: UploadRef[]
  failures: number
  cancelled?: boolean
}

export interface ClipboardImageReceiver {
  readImages?: (title: string) => Promise<ClipboardImageBatch>
}

export interface ComposerImagePasteProps {
  receiverRef: RefObject<ClipboardImageReceiver | null>
  children: ReactNode
  enabled: boolean
  onPreparing: (started: boolean) => void
  onImagePaste: (file: UploadRef) => void
  onError: (message: string) => void
}

export function ComposerImagePaste({ children }: ComposerImagePasteProps) {
  return <>{children}</>
}

export async function readClipboardImages(_title: string): Promise<ClipboardImageBatch> {
  const Clipboard = await import('expo-clipboard')
  const FileSystem = await import('expo-file-system/legacy')
  const image = await Clipboard.getImageAsync({ format: 'png' })
  if (!image) return { files: [], failures: 0 }
  if (!FileSystem.cacheDirectory) throw new Error('The image cache is unavailable.')
  const base64 = image.data.slice(image.data.indexOf(',') + 1)
  const uri = FileSystem.cacheDirectory + 'pasted-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.png'
  await FileSystem.writeAsStringAsync(uri, base64, { encoding: FileSystem.EncodingType.Base64 })
  return { files: [{ uri, name: 'pasted-image.png', type: 'image/png' }], failures: 0 }
}
