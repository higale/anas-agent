/** Match provider addresses on a copy. Requests and saved settings keep the supplied origin. */
export function providerUrlForMatching(baseUrl: string | URL): URL | undefined {
  let url: URL
  try { url = new URL(baseUrl) } catch { return }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return
  if (url.origin === 'https://cn-beijing.maas.qianwenaiapi.com') {
    url.hostname = 'maas.qianwenaiapi.com'
  } else if (url.origin === 'https://apihub.agnes-ai.cn') {
    url.hostname = 'apihub.agnes-ai.com'
  }
  return url
}
