import { useEffect, useRef, useState } from 'react'
import { useC } from '../ThemeContext'
import { FONT } from '../tokens'
import { TOSS_UI } from '../i18n/strings.toss'
import { DAILY_FREE, registerAdPrompt, type AdPromptChoice } from './ads'

/**
 * 오늘 무료 횟수를 다 썼을 때 뜨는 안내 바텀시트. 광고를 보면 24시간 무제한이 된다는 것을 AD 표시와 문구로 먼저 알린다.
 * 상세로 가는 화면(순위·검색)이 한 번씩 그려 두면 ads.ts가 횟수 소진 때만 띄운다.
 * 보조 링크·바깥 탭은 모두 "취소"(동작 취소)로 돌려준다.
 */
export function useAdPromptSheet(): React.ReactNode {
  const C = useC()
  const [open, setOpen] = useState(false)
  const resolver = useRef<((c: AdPromptChoice) => void) | null>(null)

  useEffect(() => registerAdPrompt(() => new Promise<AdPromptChoice>((resolve) => {
    resolver.current = resolve
    setOpen(true)
  })), [])

  // 시트가 떠 있는 채로 화면이 사라져도 광고 흐름이 멈추지 않게 취소로 마무리한다.
  useEffect(() => () => { resolver.current?.('cancel'); resolver.current = null }, [])

  const choose = (c: AdPromptChoice) => {
    setOpen(false)
    resolver.current?.(c)
    resolver.current = null
  }

  if (!open) return null
  return (
    <div onClick={() => choose('cancel')} style={{ position: 'fixed', inset: 0, zIndex: 30, background: 'rgba(0,0,0,0.5)' }}>
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        style={{
          position: 'absolute', left: 0, right: 0, bottom: 0, boxSizing: 'border-box',
          padding: '24px 20px calc(16px + env(safe-area-inset-bottom))', borderRadius: '20px 20px 0 0',
          background: C.surface, fontFamily: FONT.sans, textAlign: 'center',
        }}
      >
        <span style={{
          display: 'inline-block', padding: '2px 8px', borderRadius: 6, border: `1px solid ${C.textMuted}`,
          fontSize: 12, fontWeight: 700, color: C.textMuted,
        }}>AD</span>
        <div style={{ marginTop: 12, fontSize: 18, fontWeight: 700, lineHeight: 1.4, color: C.textPrimary }}>{TOSS_UI.adPromptTitle(DAILY_FREE)}</div>
        <div style={{ marginTop: 8, fontSize: 14, lineHeight: 1.5, color: C.textSub }}>{TOSS_UI.adPromptBody}</div>
        <button onClick={() => choose('watch')} style={{
          display: 'block', width: '100%', minHeight: 52, marginTop: 20, border: 'none', borderRadius: 14,
          background: C.blue, color: '#fff', fontSize: 16, fontWeight: 700, fontFamily: FONT.sans, cursor: 'pointer',
        }}>{TOSS_UI.adPromptWatch}</button>
        <button onClick={() => choose('cancel')} style={{
          display: 'block', width: '100%', minHeight: 48, marginTop: 4, border: 'none', background: 'none',
          fontSize: 14, color: C.textMuted, fontFamily: FONT.sans, cursor: 'pointer', textDecoration: 'underline',
        }}>{TOSS_UI.adPromptSkip}</button>
      </div>
    </div>
  )
}
