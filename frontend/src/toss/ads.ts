import { Storage, loadFullScreenAd, showFullScreenAd } from '@apps-in-toss/web-framework'
import { AD_GROUP_IDS } from './adGroups'

/**
 * 종목 상세 일일 무료 횟수 + 보상형 광고 "무제한 이용권". 사전 로드, 노출, 횟수, 이용권 판정을 이 모듈에서만 한다.
 * 배너는 components/TossBanner.tsx가 따로 맡고 이용권과 무관하다.
 *
 * 원칙: 광고는 기능을 막지 않는다. 미지원 환경·ID 미입력·로드 전·로드/노출 실패·저장소 오류는
 * 모두 "광고 없음"으로 보고 원래 동작을 바로 진행한다(이용권은 저장하지 않는다).
 * 막는 경우는 하나뿐이다: 오늘 무료 횟수를 다 쓰고, 안내 시트를 닫았거나 광고를 정상적으로 띄웠지만 보상 전에 닫은 경우.
 */

/** 하루 무료 상세 보기 횟수(로컬 날짜 기준). */
export const DAILY_FREE = 5
/** 보상형 광고를 끝까지 보면 이 기간 동안 횟수 제한이 없다. */
export const AD_FREE_MS = 24 * 60 * 60 * 1000

// 저장소 응답이 늦어도 화면 이동이 멈추지 않게 이 시간이 지나면 값이 없는 것으로 본다.
const STORAGE_TIMEOUT_MS = 1_000
// 로드 이벤트가 끝내 오지 않을 때 다음 로드를 막지 않도록 끊는다. 문서상 AdMob 최대 네트워크 타임아웃이 60초.
const LOAD_TIMEOUT_MS = 60_000
// show 호출 뒤 광고가 뜨지 않으면(requested/show 미수신) 실패로 보고 원래 동작으로 넘어간다.
const SHOW_START_TIMEOUT_MS = 5_000
// 광고가 뜬 뒤 dismissed가 오지 않는 경우(문서: Android 5.255.0) 화면이 멈추지 않게 하는 안전장치.
const DISMISS_FALLBACK_MS = 60_000

const KEY_USAGE_DATE = 'usage.date'
const KEY_USAGE_COUNT = 'usage.count'
const KEY_AD_FREE_UNTIL = 'ads.adFreeUntil'

// ── 영구 저장(SDK Storage — 네이티브 저장소, 앱을 꺼도 유지) ─────────────────────

interface Persisted {
  usageDate: string
  usageCount: number
  adFreeUntil: number
}

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms)
    p.then(resolve, () => resolve(fallback)).finally(() => clearTimeout(timer))
  })
}

function readRaw(key: string): Promise<string | null> {
  return withTimeout(Promise.resolve().then(() => Storage.getItem(key)), STORAGE_TIMEOUT_MS, null)
}

async function readNumber(key: string): Promise<number> {
  const n = Number(await readRaw(key))
  return Number.isFinite(n) && n > 0 ? n : 0
}

function writeRaw(key: string, v: string): void {
  Promise.resolve()
    .then(() => Storage.setItem(key, v))
    .catch((e: unknown) => console.error('[ads] 저장 실패', key, e))
}

// 저장소는 한 번만 읽고 이후에는 메모리 값을 쓴다(쓰기는 메모리와 저장소에 같이).
let persisted: Promise<Persisted> | null = null
function readPersisted(): Promise<Persisted> {
  persisted ??= Promise.all([readRaw(KEY_USAGE_DATE), readNumber(KEY_USAGE_COUNT), readNumber(KEY_AD_FREE_UNTIL)])
    .then(([usageDate, usageCount, adFreeUntil]) => ({ usageDate: usageDate ?? '', usageCount, adFreeUntil }))
  return persisted
}

const isAdFree = (s: Persisted) => s.adFreeUntil > Date.now()

function localDate(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** 날짜가 바뀌었으면 횟수를 0으로 되돌린다. */
function rollDate(s: Persisted): void {
  const today = localDate()
  if (s.usageDate === today) return
  s.usageDate = today
  s.usageCount = 0
  writeRaw(KEY_USAGE_DATE, today)
  writeRaw(KEY_USAGE_COUNT, '0')
}

// ── 로드·노출 ──────────────────────────────────────────────────────────────

function available(adGroupId: string): boolean {
  if (!adGroupId) return false
  try {
    return loadFullScreenAd.isSupported() && showFullScreenAd.isSupported()
  } catch {
    return false
  }
}

const loaded = new Set<string>()
const loading = new Map<string, Promise<boolean>>()
// 문서: 여러 광고 그룹을 동시에 로드하면 일부 Android 버전에서 이벤트가 오지 않는다 → 한 번에 하나씩 로드한다.
let loadChain: Promise<unknown> = Promise.resolve()

/** 그룹당 하나만 미리 로드한다. 이미 로드됐거나 로드 중이면 그 결과를 돌려준다. */
function preload(adGroupId: string): Promise<boolean> {
  if (loaded.has(adGroupId)) return Promise.resolve(true)
  if (!available(adGroupId)) return Promise.resolve(false)
  const pending = loading.get(adGroupId)
  if (pending) return pending
  const p = loadChain.then(() => loadOnce(adGroupId)).then((ok) => {
    loading.delete(adGroupId)
    if (ok) loaded.add(adGroupId)
    return ok
  })
  loadChain = p
  loading.set(adGroupId, p)
  return p
}

function loadOnce(adGroupId: string): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    let unregister: (() => void) | undefined
    const done = (ok: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      unregister?.()
      resolve(ok)
    }
    const timer = setTimeout(() => done(false), LOAD_TIMEOUT_MS)
    try {
      const off = loadFullScreenAd({
        options: { adGroupId },
        onEvent: (e) => { if (e.type === 'loaded') done(true) },
        onError: (e) => {
          console.error('[ads] 광고 로드 실패', adGroupId, e)
          done(false)
        },
      })
      if (settled) off()
      else unregister = off
    } catch (e) {
      console.error('[ads] 광고 로드 실패', adGroupId, e)
      done(false)
    }
  })
}

type ShowResult = 'dismissed' | 'failed'

/**
 * 로드된 광고를 띄우고, 닫히면 'dismissed', 뜨지 못했거나 안전장치 시간이 지나면 'failed'로 resolve한다.
 * 안전장치로 먼저 resolve해도 보상 이벤트는 dismissed까지 계속 받는다.
 */
function show(
  adGroupId: string,
  on: { reward?: () => void; startTimeoutMs?: number } = {},
): Promise<ShowResult> {
  // 한 번 띄운 광고는 다시 쓸 수 없다(문서) — 다음 노출 전에 새로 로드해야 한다.
  loaded.delete(adGroupId)
  return new Promise((resolve) => {
    let settled = false
    let ended = false
    let unregister: (() => void) | undefined
    const settle = (r: ShowResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(r)
    }
    const end = (r: ShowResult) => {
      settle(r)
      if (ended) return
      ended = true
      unregister?.()
    }
    let timer = setTimeout(() => settle('failed'), on.startTimeoutMs ?? SHOW_START_TIMEOUT_MS)
    const extend = () => {
      if (settled) return
      clearTimeout(timer)
      timer = setTimeout(() => settle('failed'), DISMISS_FALLBACK_MS)
    }
    try {
      const off = showFullScreenAd({
        options: { adGroupId },
        onEvent: (e) => {
          switch (e.type) {
            case 'requested':
            case 'show':
              extend()
              break
            case 'userEarnedReward':
              on.reward?.()
              break
            case 'dismissed':
              end('dismissed')
              break
            case 'failedToShow':
              end('failed')
              break
          }
        },
        onError: (e) => {
          console.error('[ads] 광고 노출 실패', adGroupId, e)
          end('failed')
        },
      })
      if (ended) off()
      else unregister = off
    } catch (e) {
      console.error('[ads] 광고 노출 실패', adGroupId, e)
      end('failed')
    }
  })
}

// 한 번에 하나만 처리한다. 판정 중·시트·광고가 떠 있는 동안 들어온 호출(연타)은 무시한다.
let busy = false

// ── 안내 시트 ──────────────────────────────────────────────────────────────

/** watch = 광고 보고 이용권 받기, cancel = 시트만 닫고 원래 동작 취소(보조 링크·바깥 탭). */
export type AdPromptChoice = 'watch' | 'cancel'
type AdPrompt = () => Promise<AdPromptChoice>
let promptHandler: AdPrompt | null = null

/** 안내 시트를 그리는 컴포넌트가 등록한다. 해제 함수를 돌려준다. 등록된 시트가 없으면 막지 않고 진행한다. */
export function registerAdPrompt(fn: AdPrompt): () => void {
  promptHandler = fn
  return () => { if (promptHandler === fn) promptHandler = null }
}

// ── 상세 진입 횟수 제한 ────────────────────────────────────────────────────

/** 상세로 가는 목록·검색 화면에서 부른다. 이용권이 없으면 보상형 광고를 미리 로드한다. */
export function preloadDetailReward(): void {
  void readPersisted().then((s) => {
    if (!isAdFree(s)) void preloadAdFreeReward()
  })
}

/**
 * 상세 화면으로 이동하기 전에 부른다. 이용권이 있으면 바로, 오늘 무료 횟수가 남았으면 횟수를 올리고 proceed한다.
 * 횟수를 다 썼으면 안내 시트를 띄우고, 보상형 광고를 끝까지 보면 이용권을 저장하고 proceed한다.
 * 시트를 닫거나 보상 전에 광고를 닫으면 proceed하지 않는다. 광고를 못 띄우면 막지 않고 proceed한다.
 */
export function withDetailAccess(proceed: () => void): void {
  if (busy) return
  busy = true
  runDetailEntry()
    .catch((e: unknown) => { console.error('[ads] 횟수 제한 처리 실패', e); return true })
    .then((go) => { busy = false; if (go) proceed() })
}

/** 이어서 상세로 가야 하면 true. */
async function runDetailEntry(): Promise<boolean> {
  const s = await readPersisted()
  if (isAdFree(s)) return true
  rollDate(s)
  if (s.usageCount < DAILY_FREE) {
    s.usageCount += 1
    writeRaw(KEY_USAGE_COUNT, String(s.usageCount))
    return true
  }

  // 횟수 소진 — 광고를 보여 줄 수 없는 환경이면 막지 않는다.
  const id = AD_GROUP_IDS.adFreeReward
  if (!loaded.has(id) || !promptHandler) return true
  if ((await promptHandler()) === 'cancel') return false

  let rewarded = false
  const result = await show(id, { reward: () => { rewarded = true; grantPass(s) } })
  // 보상을 받았거나 광고가 뜨지 못했으면 진행, 보상 없이 닫았으면 잠긴 채 둔다.
  return rewarded || result === 'failed'
}

// ── 무제한 이용권(보상형) ───────────────────────────────────────────────────

/** 이 환경에서 이용권 광고를 쓸 수 있는지(지원 버전 + 그룹 ID 입력). */
export function isAdFreeRewardAvailable(): boolean {
  return available(AD_GROUP_IDS.adFreeReward)
}

/** 이용권 만료 시각(ms). 없거나 지났으면 null. */
export async function getAdFreeUntil(): Promise<number | null> {
  const s = await readPersisted()
  return isAdFree(s) ? s.adFreeUntil : null
}

// 보상 이벤트가 show의 resolve(안전장치 포함)보다 늦게 올 수 있어 받는 즉시 구독자에게 알린다.
// 실기기에서 보상을 받고도 버튼이 화면을 다시 그릴 때까지 바뀌지 않은 적이 있다.
const adFreeListeners = new Set<(until: number) => void>()

function grantPass(s: Persisted): void {
  const until = Date.now() + AD_FREE_MS
  s.adFreeUntil = until
  writeRaw(KEY_AD_FREE_UNTIL, String(until))
  adFreeListeners.forEach((cb) => cb(until))
}

/** 이용권이 새로 생기면 만료 시각으로 cb를 부른다. 해제 함수를 돌려준다. */
export function subscribeAdFree(cb: (until: number) => void): () => void {
  adFreeListeners.add(cb)
  return () => { adFreeListeners.delete(cb) }
}

/** 보상형 광고를 미리 로드한다. 로드되면 true. */
export function preloadAdFreeReward(): Promise<boolean> {
  return preload(AD_GROUP_IDS.adFreeReward)
}

/**
 * 순위 화면 이용권 버튼용 보상형 광고. 보상 이벤트(끝까지 시청)를 받았을 때만 "지금 + 24시간"을 저장한다 — dismissed만으로는 주지 않는다.
 * 광고가 닫힌 뒤 이용권 만료 시각(없으면 null)을 돌려준다.
 */
export async function showAdFreeReward(): Promise<number | null> {
  const id = AD_GROUP_IDS.adFreeReward
  if (busy || !loaded.has(id)) return getAdFreeUntil()
  busy = true
  try {
    const s = await readPersisted()
    await show(id, {
      // 보상형은 닫힌 뒤 이어갈 동작이 없으니 "광고가 안 떴다" 판정을 짧게 두지 않는다 —
      // 시청 중에 끝난 것으로 보고 다음 광고를 로드하거나 버튼을 되살리면 안 된다.
      startTimeoutMs: DISMISS_FALLBACK_MS,
      reward: () => grantPass(s),
    })
  } finally {
    busy = false
  }
  return getAdFreeUntil()
}
