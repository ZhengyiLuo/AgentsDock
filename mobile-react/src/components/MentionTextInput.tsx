import { forwardRef, useImperativeHandle, useMemo, useRef } from 'react'
import type { TextInputProps, TextProps } from 'react-native'
import { usePalette } from '../theme'
import { validChatReferences } from '../lib/chat-references'
import { validTeamReferences } from '../lib/team-references'
import type { ChatReference, TeamReference } from '../types'
import { Text, TextInput } from './AppText'

type ReferenceContent = {
  value: string
  chatReferences: readonly ChatReference[]
  teamReferences: readonly TeamReference[]
  sourceSessionId: string
}

// The OS text position must move with the displayed token, including with Fabric TextInput.
export function setMentionCaret(input: TextInput | null, caret: number) {
  input?.setSelection(caret, caret)
}

function useMentionContent(value: string, chatReferences: readonly ChatReference[], teamReferences: readonly TeamReference[], sourceSessionId: string) {
  const colors = usePalette()
  const spans = useMemo(() => {
    if (!chatReferences.length && !teamReferences.length) return []
    const chats = validChatReferences(value, chatReferences, sourceSessionId)
    return [...chats, ...validTeamReferences(value, teamReferences, chats)]
      .sort((a, b) => a.source_text_start - b.source_text_start)
  }, [value, chatReferences, teamReferences, sourceSessionId])
  const segments = []
  let offset = 0
  for (const span of spans) {
    const start = span.source_text_start, end = span.source_text_end
    if (start > offset) segments.push(value.slice(offset, start))
    segments.push(<Text inheritTextStyle key={start} style={{ backgroundColor: colors.mentionBackground, color: colors.mentionText }}>{value.slice(start, end)}</Text>)
    offset = end
  }
  if (spans.length && offset < value.length) segments.push(value.slice(offset))
  return { spans, segments }
}

export function MentionText({ value, chatReferences, teamReferences, sourceSessionId, ...props }: ReferenceContent & TextProps) {
  const { spans, segments } = useMentionContent(value, chatReferences, teamReferences, sourceSessionId)
  return <Text {...props}>{spans.length ? segments : value}</Text>
}

// Native selection offsets, JS string slices and the server contract all use UTF-16.
export const MentionTextInput = forwardRef<TextInput, ReferenceContent & TextInputProps>(function MentionTextInput({
  value, chatReferences, teamReferences, sourceSessionId, onChangeText, onSelectionChange, ...props
}, ref) {
  const input = useRef<TextInput>(null)
  useImperativeHandle(ref, () => input.current!, [])
  const selection = useRef({ start: value.length, end: value.length })
  const { spans, segments } = useMentionContent(value, chatReferences, teamReferences, sourceSessionId)
  return <TextInput {...props} ref={input} value={spans.length ? undefined : value}
    onSelectionChange={event => {
      let { start, end } = event.nativeEvent.selection
      if (start === end) {
        const inside = spans.find(span => span.source_text_start < start && start < span.source_text_end)
        if (inside) {
          const left = inside.source_text_start, right = inside.source_text_end
          const previous = selection.current
          start = previous.start === previous.end && previous.start === left && start === left + 1 ? right
            : previous.start === previous.end && previous.start === right && start === right - 1 ? left
            : start - left < right - start ? left : right
          end = start
          setMentionCaret(input.current, start)
        }
      }
      selection.current = { start, end }
      if (start === event.nativeEvent.selection.start && end === event.nativeEvent.selection.end) onSelectionChange?.(event)
      else onSelectionChange?.({ ...event, nativeEvent: { ...event.nativeEvent, selection: { start, end } } })
    }}
    onChangeText={next => {
      // Expand a native deletion only when its exact replacement matches the last selection.
      // Dictation, autocorrect, paste and replacements still use normal range reconciliation.
      if (spans.length && next.length < value.length) {
        const { start, end } = selection.current
        const removed = value.length - next.length
        const candidates = start === end ? [[start - removed, start], [start, start + removed]] : [[start, end]]
        for (const [from, to] of candidates) {
          if (from < 0 || to > value.length || value.slice(0, from) + value.slice(to) !== next) continue
          const touched = spans.filter(span => span.source_text_start < to && from < span.source_text_end)
          if (!touched.length) break
          let lo = Math.min(from, touched[0].source_text_start)
          let hi = Math.max(to, touched[touched.length - 1].source_text_end)
          if (start === end && value[hi] === ' ') hi++
          else if (start === end && value[lo - 1] === ' ') lo--
          next = value.slice(0, lo) + value.slice(hi)
          selection.current = { start: lo, end: lo }
          const node = input.current
          requestAnimationFrame(() => { if (node && node === input.current && selection.current.start === lo) setMentionCaret(node, lo) })
          break
        }
      }
      onChangeText?.(next)
    }}
  >{spans.length ? <Text inheritTextStyle>{segments}</Text> : undefined}</TextInput>
})
