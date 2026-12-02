// PARTNER HELPERS — for a community app that hosts Unity Chant for its members.
// Run these on your SERVER (they use your community's plugin secret; never ship it to a browser).
//
//   1. signMemberToken: vouch for one of your members → Unity Chant signs them in as that member
//   2. embedUrl: the chant screen for that member, to put in an <iframe>
//   3. verifyWebhook: check that a webhook really came from Unity Chant, then read it

import crypto from 'node:crypto'

export interface MemberToken {
  /** your app's id for the member (stable; it is how Unity Chant recognises them next time) */
  userId: string
  /** the name other members see */
  username: string
  imageUrl?: string | null
}

/** A signed member token, good for `ttlSeconds` (default 4 hours). Format: base64url(payload).hex(hmac-sha256) */
export function signMemberToken(member: MemberToken, pluginSecret: string, ttlSeconds = 4 * 3600): string {
  if (!member.userId || !member.username) throw new Error('signMemberToken: userId and username are required')
  const payload = { userId: String(member.userId), username: String(member.username), imageUrl: member.imageUrl ?? null, exp: Math.floor(Date.now() / 1000) + ttlSeconds }
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${data}.${crypto.createHmac('sha256', pluginSecret).update(data).digest('hex')}`
}

/** The embeddable chant screen for one member: classic or fast, Unity Chant shows the right one. */
export function embedUrl(opts: { baseUrl?: string; communitySlug: string; chantId: string; memberToken: string }): string {
  const base = (opts.baseUrl || 'https://unionchant.vercel.app').replace(/\/$/, '')
  return `${base}/embed/${encodeURIComponent(opts.communitySlug)}/${encodeURIComponent(opts.chantId)}?pluginToken=${encodeURIComponent(opts.memberToken)}`
}

export interface WebhookEnvelope<T = Record<string, unknown>> {
  event: 'idea_submitted' | 'vote_cast' | 'tier_complete' | 'winner_declared' | string
  timestamp: string
  data: T & { deliberationId?: string; chantMode?: 'classic' | 'fast' }
}

/**
 * Check a webhook: pass the RAW request body (the exact string/bytes received), the
 * X-UC-Signature header and your integration's secret. Returns the parsed envelope,
 * or null when the signature does not match (reject the request).
 */
export function verifyWebhook<T = Record<string, unknown>>(rawBody: string | Buffer, signature: string | null | undefined, secret: string): WebhookEnvelope<T> | null {
  if (!signature) return null
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex')
  const a = Buffer.from(signature, 'hex'), b = Buffer.from(expected, 'hex')
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null
  try { return JSON.parse(rawBody.toString()) as WebhookEnvelope<T> } catch { return null }
}
