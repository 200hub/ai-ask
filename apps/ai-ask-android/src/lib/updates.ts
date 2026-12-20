import { CapacitorHttp } from '@capacitor/core'
import { capacitor } from '@h-ai/capacitor'
import parse from 'semver/functions/parse.js'
import { version as previewVersion } from '../../package.json'
import { MOBILE } from './constants'

const repository = '200hub/ai-ask'
const releases = `https://github.com/${repository}/releases`
const feed = `https://api.github.com/repos/${repository}/releases/latest`
const mirror = 'https://gh-proxy.com/'
export const latestReleaseUrl = `${releases}/latest`

/**
 * 读取已安装的 APK。仅网页预览使用工作区版本，不模拟 Android 构建号。
 * @returns 版本名称和原生构建号
 * @throws 原生桥接读取失败时拒绝，避免用预览版本判断升级
 * @example const { version, build } = await installedVersion()
 */
export async function installedVersion() {
  if (!capacitor.isNative())
    return { version: previewVersion, build: '' }
  const result = await capacitor.device.getAppVersion()
  if (!result.success)
    throw new Error('Could not read installed version', { cause: result.error })
  if (!result.data.version || !result.data.build)
    throw new Error('Missing Android version information')
  return result.data
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 仅查询公开发布，按 SemVer 比较，下载地址由仓库、版本和发布脚本的 APK 命名规则共同限定。
 * @param current - 本机版本名称，如 0.0.1-beta.9
 * @returns 有更新时返回版本和 APK 地址，无需升级时返回 null
 * @throws 网络、发布信息或对应安装包不可用时拒绝，不能据此判断已是最新版
 * @example const update = await checkForUpdate('0.0.1-beta.9')
 */
export async function checkForUpdate(current: string) {
  try {
    return await queryRelease(current, feed, 6000)
  }
  catch {
    return queryRelease(current, mirror + feed, MOBILE.requestTimeoutMs)
  }
}

async function queryRelease(current: string, url: string, timeout: number) {
  const request = CapacitorHttp.get({
    url,
    headers: { Accept: 'application/vnd.github+json' },
    disableRedirects: true,
    connectTimeout: timeout,
    readTimeout: timeout,
    responseType: 'json',
    webFetchExtra: capacitor.isNative()
      ? undefined
      : {
          credentials: 'omit',
          redirect: 'error',
          cache: 'no-store',
          signal: AbortSignal.timeout(timeout),
        },
  })
  // 原生的读取超时只限制单次读取，另给整次查询设置上限。迟到的结果不触发下载。
  let timer: ReturnType<typeof setTimeout> | undefined
  const response = await Promise.race([request, new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Release check timed out')), timeout)
  })]).finally(() => clearTimeout(timer))
  if (response.status !== 200)
    throw new Error(`Release check failed with HTTP ${response.status}`)
  const release: unknown = response.data
  if (!isRecord(release) || release.draft !== false || release.prerelease !== false || typeof release.tag_name !== 'string' || !Array.isArray(release.assets))
    throw new Error('Invalid GitHub release')

  const candidate = parse(release.tag_name.slice(1))
  if (!candidate)
    throw new Error('Invalid application release version')
  const version = candidate.version + (candidate.build.length ? `+${candidate.build.join('.')}` : '')
  if (release.tag_name !== `v${version}`)
    throw new Error('Invalid application release version')
  if (candidate.compare(current) <= 0)
    return null

  const name = `ai-ask-android-${version}.apk`
  const assetUrl = `${releases}/download/v${encodeURIComponent(version)}/${encodeURIComponent(name)}`
  const asset: unknown = release.assets.find((item: unknown) => isRecord(item) && item.name === name)
  if (!isRecord(asset) || asset.state !== 'uploaded'
    || typeof asset.browser_download_url !== 'string' || asset.browser_download_url.replaceAll('+', '%2B') !== assetUrl
    || typeof asset.size !== 'number' || !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > 128 * 1024 * 1024
    || typeof asset.digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(asset.digest)) {
    throw new Error('Android release asset unavailable')
  }
  return { version, url: assetUrl, size: asset.size, sha256: asset.digest.slice(7) }
}
