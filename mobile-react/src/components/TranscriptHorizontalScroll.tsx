import { createContext, forwardRef, useContext, type ReactElement } from 'react'
import { ScrollView, type ScrollViewProps } from 'react-native'

export const TranscriptScrollGuard = createContext<(scroll: ReactElement, axis: 'vertical' | 'horizontal') => ReactElement>(scroll => scroll)

// FlashList needs the native ScrollView ref for offsets and reading anchors.
export const TranscriptVerticalScroll = forwardRef<ScrollView, ScrollViewProps>(function TranscriptVerticalScroll(props, ref) {
  const guard = useContext(TranscriptScrollGuard)
  return guard(<ScrollView {...props} ref={ref} />, 'vertical')
})

export function TranscriptHorizontalScroll(props: ScrollViewProps) {
  const guard = useContext(TranscriptScrollGuard)
  return guard(<ScrollView {...props} />, 'horizontal')
}
