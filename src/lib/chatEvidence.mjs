export function evidenceUrl(value) {
  if (typeof value !== "string" || !value.trim()) return null
  try {
    const url = new URL(value, "https://www.yuqi.site")
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null
    return url.href
  } catch { return null }
}

export function mergeEvidence(...groups) {
  const byUrl = new Map()
  for (const item of groups.flat()) {
    if (!item || typeof item !== "object") continue
    const url = evidenceUrl(item.url)
    if (!url) continue
    const previous = byUrl.get(url) || {}
    const sourceRequiresLogin = previous.sourceRequiresLogin === true || item.sourceRequiresLogin === true
    byUrl.set(url, { ...previous, ...item, url,
      sourceRequiresLogin,
      title: item.title || previous.title || new URL(url).hostname,
      snippet: sourceRequiresLogin ? "" : item.snippet || previous.snippet || "" })
  }
  return [...byUrl.values()].slice(0, 12)
}

export function isSourceLinked(answer, url) {
  const links = String(answer || "").matchAll(/\]\(([^\s)]+)(?:\s+"[^"]*")?\)/g)
  return [...links].some((match) => evidenceUrl(match[1]) === url)
}

function profileKey(href) {
  const url = new URL(href)
  return url.host.replace(/^www\./, "") + url.pathname.replace(/\/+$/, "")
}

// Profiles are navigation, not retrieved evidence. A cited profile stays in its numbered slot.
export function answerProfiles(profiles, sources, question, answer) {
  if (!answer?.trim() || !profiles.length) return []
  if (!sources.length) {
    const personal = /\b(?:socials?|profiles?|linkedin|instagram|leetcode|github|intro(?:duce)? (?:him|yuqi)|who is (?:he|yuqi)|about (?:him|yuqi))\b|社交|账号|帐号|个人主页|介绍.{0,5}(?:他|yuqi)|(?:他|yuqi)是谁/i
    return personal.test(question) || profiles.some(({ url }) => answer.includes(profileKey(url))) ? profiles : []
  }
  const cited = new Set(sources.map(source => profileKey(source.url)))
  return profiles.filter(profile => !cited.has(profileKey(profile.url)))
}
