import { useCallback, useRef, useState, type ComponentProps } from 'react'
import { UITextView as NativeUITextView } from '@bsky.app/react-native-uitextview'
import { Platform, Text as NativeText, UIManager, type LayoutChangeEvent } from 'react-native'

type SelectableTextProps = ComponentProps<typeof NativeUITextView>

const nativeUITextViewAvailable = Platform.OS === 'ios'
  && nativeViewManagerIsAvailable('RNUITextView')
  && nativeViewManagerIsAvailable('RNUITextViewChild')

export function SelectableText({ uiTextView, onSelectionChange, ...props }: SelectableTextProps) {
  if (nativeUITextViewAvailable) {
    if (uiTextView) return <WidthAwareNativeText uiTextView onSelectionChange={onSelectionChange} {...props} />
    return <NativeUITextView uiTextView={uiTextView} onSelectionChange={onSelectionChange} {...props} />
  }
  return <NativeText {...props} />
}

function WidthAwareNativeText({ onLayout, ...props }: SelectableTextProps) {
  const measuredWidth = useRef<number | null>(null)
  const currentGeneration = useRef(0)
  const [generation, setGeneration] = useState(0)
  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    if (generation !== currentGeneration.current) return
    onLayout?.(event)
    const width = Math.round(event.nativeEvent.layout.width * 100) / 100
    if (!Number.isFinite(width) || width <= 0 || width === measuredWidth.current) return
    const previousWidth = measuredWidth.current
    measuredWidth.current = width
    if (previousWidth == null) return
    // UITextView can wrap at the new width while still clipping glyphs to its
    // previous width after rotation. Its frame redraw alone does not repair
    // that native paint state. Replace only this text surface on a measured
    // width change; initial layout, streaming and height changes stay stable.
    currentGeneration.current += 1
    setGeneration(currentGeneration.current)
  }, [generation, onLayout])
  return <NativeUITextView key={generation} {...props} onLayout={handleLayout} />
}

export function selectableUITextViewIsAvailable(): boolean {
  return nativeUITextViewAvailable
}

function nativeViewManagerIsAvailable(name: string): boolean {
  try {
    if (typeof UIManager.hasViewManagerConfig === 'function') {
      return UIManager.hasViewManagerConfig(name)
    }
    if (typeof UIManager.getViewManagerConfig === 'function') {
      return UIManager.getViewManagerConfig(name) != null
    }
  } catch {
    return false
  }
  return false
}
