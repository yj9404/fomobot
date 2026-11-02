import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// SDK 목: 저장소는 메모리 Map, 로드는 바로 loaded, 노출은 콜백을 잡아 두고 테스트가 이벤트를 보낸다.
const store = new Map<string, string>()
type ShowArgs = { options: { adGroupId: string }; onEvent: (e: { type: string; data?: unknown }) => void; onError: (e: Error) => void }
const shows: ShowArgs[] = []
const sdk = vi.hoisted(() => ({ loadFails: false }))

vi.mock('@apps-in-toss/web-framework', () => {
  const supported = () => true
  return {
    Storage: {
      getItem: async (k: string) => store.get(k) ?? null,
      setItem: async (k: string, v: string) => { store.set(k, v) },
    },
    loadFullScreenAd: Object.assign(
      (args: { onEvent: (e: { type: 'loaded' }) => void; onError: (e: Error) => void }) => {
        setTimeout(() => (sdk.loadFails ? args.onError(new Error('no fill')) : args.onEvent({ type: 'loaded' })), 0)
        return () => {}
      },
      { isSupported: supported },
    ),
    showFullScreenAd: Object.assign(
      (args: ShowArgs) => {
        shows.push(args)
        return () => {}
      },
      { isSupported: supported },
    ),
  }
})

type Ads = typeof import('./ads')
let ads: Ads

async function flush() {
  await vi.advanceTimersByTimeAsync(0)
  await vi.advanceTimersByTimeAsync(0)
}

/** 상세로 한 번 들어간다(목록 화면 preload → 탭). proceed가 불렸는지 돌려준다. */
async function enterDetail(): Promise<{ proceeded: () => boolean }> {
  ads.preloadDetailReward()
  await flush()
  let proceeded = false
  ads.withDetailAccess(() => { proceeded = true })
  await flush()
  return { proceeded: () => proceeded }
}

// 안내 시트 목: 띄워지면 prompts를 세고, 테스트가 answer로 응답한다.
let prompts = 0
let pendingAnswer: ((c: 'watch' | 'cancel') => void) | null = null
let unregister: () => void = () => {}
function registerPrompt() {
  unregister = ads.registerAdPrompt(() => new Promise((resolve) => { prompts++; pendingAnswer = resolve }))
}
function answer(c: 'watch' | 'cancel') { pendingAnswer!(c); pendingAnswer = null }

function emit(type: string) {
  shows[shows.length - 1]!.onEvent({ type, ...(type === 'userEarnedReward' ? { data: { unitType: 'pass', unitAmount: 1 } } : {}) })
}

beforeEach(async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-27T12:00:00'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  store.clear()
  shows.length = 0
  sdk.loadFails = false
  vi.resetModules()
  ads = await import('./ads')
  prompts = 0
  pendingAnswer = null
  registerPrompt()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('상세 일일 무료 횟수', () => {
  /** 오늘 무료 횟수를 모두 쓴다. */
  async function useUpFree() {
    for (let i = 0; i < ads.DAILY_FREE; i++) expect((await enterDetail()).proceeded()).toBe(true)
    expect(prompts).toBe(0)
    expect(shows).toHaveLength(0)
  }

  it('무료 횟수 안에서는 시트도 광고도 없이 진행하고 횟수를 저장한다', async () => {
    await useUpFree()
    expect(store.get('usage.count')).toBe(String(ads.DAILY_FREE))
    expect(store.get('usage.date')).toBe('2026-10-27')
  })

  it('횟수를 다 쓰면 시트를 띄우고, 주 버튼 → 보상 → 이용권 저장 후 진행한다', async () => {
    await useUpFree()
    const next = await enterDetail()
    expect(prompts).toBe(1)
    expect(shows).toHaveLength(0) // 시트 응답 전에는 광고 없음
    expect(next.proceeded()).toBe(false)

    answer('watch')
    await flush()
    expect(shows).toHaveLength(1)
    emit('show')
    expect(next.proceeded()).toBe(false)
    emit('userEarnedReward'); emit('dismissed')
    await flush()
    expect(next.proceeded()).toBe(true)
    expect(store.get('ads.adFreeUntil')).toBe(String(Date.now() + ads.AD_FREE_MS))
    expect(store.get('usage.count')).toBe(String(ads.DAILY_FREE)) // 이용권으로 진행한 시도는 세지 않는다
  })

  it('이용권이 활성이면 횟수를 세지 않고 시트 없이 무제한이다', async () => {
    await useUpFree()
    await enterDetail()
    answer('watch'); await flush()
    emit('show'); emit('userEarnedReward'); emit('dismissed')
    await flush()

    for (let i = 0; i < 20; i++) expect((await enterDetail()).proceeded()).toBe(true)
    expect(prompts).toBe(1)
    expect(shows).toHaveLength(1)
    expect(store.get('usage.count')).toBe(String(ads.DAILY_FREE))

    // 이용권이 끝나면(같은 날이어도) 다시 소진 상태로 돌아온다.
    vi.advanceTimersByTime(ads.AD_FREE_MS - 1_000)
    expect((await enterDetail()).proceeded()).toBe(true)
    vi.advanceTimersByTime(2_000)
    await enterDetail()
  })

  it('시트의 보조 링크·바깥 탭은 동작을 취소하고 횟수를 세지 않는다', async () => {
    await useUpFree()
    const next = await enterDetail()
    answer('cancel')
    await flush()
    expect(next.proceeded()).toBe(false)
    expect(shows).toHaveLength(0)
    expect(store.get('usage.count')).toBe(String(ads.DAILY_FREE))
    expect(store.has('ads.adFreeUntil')).toBe(false)
    // 취소 뒤에도 연타 잠금은 풀려 다시 시트가 뜬다.
    await enterDetail()
    expect(prompts).toBe(2)
  })

  it('보상 전에 광고를 닫으면 이용권 없이 잠긴 채 둔다', async () => {
    await useUpFree()
    const next = await enterDetail()
    answer('watch'); await flush()
    emit('show'); emit('dismissed')
    await flush()
    expect(next.proceeded()).toBe(false)
    expect(store.has('ads.adFreeUntil')).toBe(false)
    expect((await enterDetail()).proceeded()).toBe(false) // 새 광고를 로드해 다시 시트
    expect(prompts).toBe(2)
  })

  it('노출 실패면 막지 않고 진행하되 이용권은 저장하지 않는다', async () => {
    await useUpFree()
    const next = await enterDetail()
    answer('watch'); await flush()
    shows[0]!.onError(new Error('boom'))
    await flush()
    expect(next.proceeded()).toBe(true)
    expect(store.has('ads.adFreeUntil')).toBe(false)
  })

  it('광고가 뜨지 않으면 안전장치 시간 뒤 진행한다', async () => {
    await useUpFree()
    const next = await enterDetail()
    answer('watch')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(next.proceeded()).toBe(true)
    expect(store.has('ads.adFreeUntil')).toBe(false)
  })

  it('로드 실패·시트 미등록이면 시트 없이 진행한다', async () => {
    sdk.loadFails = true
    await useUpFree()
    expect((await enterDetail()).proceeded()).toBe(true)
    expect(prompts).toBe(0)

    sdk.loadFails = false
    unregister()
    expect((await enterDetail()).proceeded()).toBe(true)
    expect(prompts).toBe(0)
    expect(shows).toHaveLength(0)
  })

  it('날짜가 바뀌면 횟수가 0으로 돌아간다', async () => {
    await useUpFree()
    await enterDetail() // 소진 → 시트
    answer('cancel'); await flush()

    vi.advanceTimersByTime(24 * 60 * 60 * 1000)
    prompts = 0
    await useUpFree() // 다음 날 다시 5번 무료
    expect(store.get('usage.date')).toBe('2026-10-28')
    expect(store.get('usage.count')).toBe(String(ads.DAILY_FREE))
  })

  it('횟수와 이용권은 앱을 다시 켜도 이어진다', async () => {
    await useUpFree()
    vi.resetModules()
    ads = await import('./ads')
    registerPrompt()
    await enterDetail()
    expect(prompts).toBe(1) // 재시작 후에도 소진 상태
    answer('watch'); await flush()
    emit('show'); emit('userEarnedReward'); emit('dismissed')
    await flush()

    vi.resetModules()
    ads = await import('./ads')
    registerPrompt()
    for (let i = 0; i < 3; i++) expect((await enterDetail()).proceeded()).toBe(true)
    expect(prompts).toBe(1) // 이용권도 유지
  })

  it('시트나 광고가 떠 있는 동안 들어온 탭은 무시한다', async () => {
    await useUpFree()
    await enterDetail()
    let second = false
    ads.withDetailAccess(() => { second = true })
    answer('watch'); await flush()
    emit('show'); emit('dismissed')
    await flush()
    expect(second).toBe(false)
    expect(store.get('usage.count')).toBe(String(ads.DAILY_FREE))
  })
})

describe('무제한 이용권 버튼', () => {
  async function watchReward(events: string[]): Promise<number | null> {
    const loaded = ads.preloadAdFreeReward()
    await flush()
    expect(await loaded).toBe(true)
    const result = ads.showAdFreeReward()
    await flush()
    for (const e of events) emit(e)
    return result
  }

  it('보상 이벤트를 받으면 24시간 동안 횟수 제한이 없다', async () => {
    const until = await watchReward(['show', 'userEarnedReward', 'dismissed'])
    expect(until).toBe(Date.now() + ads.AD_FREE_MS)
    expect(store.get('ads.adFreeUntil')).toBe(String(until))

    for (let i = 0; i < 12; i++) expect((await enterDetail()).proceeded()).toBe(true)
    expect(shows).toHaveLength(1) // 보상형 1회뿐
    expect(prompts).toBe(0) // 이용권이 있으면 시트도 없다

    vi.advanceTimersByTime(ads.AD_FREE_MS)
    expect(await ads.getAdFreeUntil()).toBeNull()
    // 다음 날이라 무료 5번이 다시 생기고, 6번째에 시트가 뜬다.
    for (let i = 0; i < ads.DAILY_FREE + 1; i++) await enterDetail()
    expect(prompts).toBe(1)
  })

  it('보상 이벤트를 받는 즉시 구독자에게 알리고, 이벤트가 늦어도 5초 만에 끝내지 않는다', async () => {
    const got: number[] = []
    ads.subscribeAdFree((u) => got.push(u))
    const loadedP = ads.preloadAdFreeReward()
    await flush()
    await loadedP
    let resolved = false
    void ads.showAdFreeReward().then(() => { resolved = true })
    await vi.advanceTimersByTimeAsync(10_000) // 이벤트가 하나도 오지 않은 채 10초
    expect(resolved).toBe(false)

    emit('userEarnedReward')
    expect(got).toEqual([Date.now() + ads.AD_FREE_MS])
    emit('dismissed')
    await flush()
    expect(resolved).toBe(true)
  })

  it('끝까지 보지 않고 닫으면 이용권을 주지 않는다', async () => {
    expect(await watchReward(['show', 'dismissed'])).toBeNull()
    expect(store.has('ads.adFreeUntil')).toBe(false)
  })
})
