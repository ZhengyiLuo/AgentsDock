import { createContext, useContext, type ReactElement } from 'react'
import { ScrollView, type ScrollViewProps } from 'react-native'

export const TranscriptScrollGuard = createContext<(scroll: ReactElement) => ReactElement>(scroll => scroll)

export function TranscriptHorizontalScroll(props: ScrollViewProps) {
  const guard = useContext(TranscriptScrollGuard)
  return guard(<ScrollView {...props} />)
}
