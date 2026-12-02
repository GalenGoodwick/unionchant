import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { cached } from '@/lib/cache'

import { isAdmin } from '@/lib/admin'
import type { Prisma } from '@prisma/client'
import { newFastState, fastSettingsOf } from '@/lib/fast-chant/store'
import { isTempUser } from '@/lib/auth'
import { sendEmail } from '@/lib/email'
import { followedNewDelibEmail } from '@/lib/email-templates'
import { getViewerCounts } from '@/lib/viewers'

// GET /api/deliberations - List all public deliberations
export async function GET(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions)
    const { searchParams } = new URL(req.url)
    const tag = searchParams.get('tag')

    let userId: string | null = null
    if (session?.user?.email) {
      const user = await prisma.user.findUnique({
        where: { email: session.user.email },
        select: { id: true },
      })
      userId = user?.id ?? null
    }

    const cacheKey = `deliberations:${userId || 'anon'}:${tag || ''}`
    const result = await cached(cacheKey, 10_000, async () => {
      // Get community IDs user is a member of (for private chant access)
      let memberCommunityIds: string[] = []
      if (userId) {
        const memberships = await prisma.communityMember.findMany({
          where: { userId },
          select: { communityId: true },
        })
        memberCommunityIds = memberships.map(m => m.communityId)
      }

      const deliberations = await prisma.deliberation.findMany({
        where: {
          ...(tag ? { tags: { has: tag } } : {}),
          OR: [
            { isPublic: true },
            ...(memberCommunityIds.length > 0
              ? [{ isPublic: false, communityId: { in: memberCommunityIds } }]
              : []),
          ],
        },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          question: true,
          description: true,
          phase: true,
          isPublic: true,
          isPinned: true,
          upvoteCount: true,
          continuousFlow: true,
          chantMode: true,
          allowAI: true,
          tags: true,
          currentTier: true,
          createdAt: true,
          creatorId: true,
          creator: {
            select: { id: true, name: true, status: true },
          },
          community: {
            select: { id: true, name: true },
          },
          ideas: {
            where: { status: 'WINNER' },
            select: { text: true },
            take: 1,
          },
          _count: {
            select: { members: true, ideas: true, cells: true },
          },
          podiums: {
            select: { id: true, title: true },
            take: 1,
            orderBy: { createdAt: 'desc' as const },
          },
          podiumContext: {
            select: { id: true, title: true },
          },
          cells: {
            select: {
              tier: true,
              _count: { select: { votes: true } },
              participants: {
                where: { votedAt: { not: null } },
                select: { userId: true },
              },
            },
          },
        },
      })

      // Check which deliberations the user has upvoted
      let upvotedIds = new Set<string>()
      if (userId) {
        const userUpvotes = await prisma.deliberationUpvote.findMany({
          where: {
            userId,
            deliberationId: { in: deliberations.map(d => d.id) },
          },
          select: { deliberationId: true },
        })
        upvotedIds = new Set(userUpvotes.map(u => u.deliberationId))
      }

      const viewerCounts = getViewerCounts(deliberations.map(d => d.id))

      // Calculate userStatus for each deliberation if user is logged in
      let userStatusMap = new Map<string, any>()
      if (userId) {
        // Get user memberships
        const memberships = await prisma.deliberationMember.findMany({
          where: {
            userId,
            deliberationId: { in: deliberations.map(d => d.id) }
          },
          select: { deliberationId: true }
        })
        const membershipIds = new Set(memberships.map(m => m.deliberationId))

        // Get user ideas
        const userIdeas = await prisma.idea.findMany({
          where: {
            authorId: userId,
            deliberationId: { in: deliberations.map(d => d.id) }
          },
          select: { deliberationId: true }
        })
        const ideasMap = new Set(userIdeas.map(i => i.deliberationId))

        // Get user's active cells and votes
        const activeCells = await prisma.cellParticipation.findMany({
          where: {
            userId,
            cell: {
              deliberationId: { in: deliberations.map(d => d.id) },
              status: 'VOTING'
            }
          },
          select: {
            cell: {
              select: {
                deliberationId: true,
                tier: true
              }
            },
            votedAt: true
          }
        })

        for (const delib of deliberations) {
          const isMember = membershipIds.has(delib.id)
          const hasSubmittedIdea = ideasMap.has(delib.id)
          const userCells = activeCells.filter(c => c.cell.deliberationId === delib.id && c.cell.tier === delib.currentTier)
          const isInActiveCell = userCells.length > 0
          const hasVotedInCurrentTier = userCells.some(c => c.votedAt !== null)

          userStatusMap.set(delib.id, {
            isMember,
            hasSubmittedIdea,
            isInActiveCell,
            hasVotedInCurrentTier,
            isCreator: delib.creatorId === userId,
          })
        }
      }

      // A fast chant's ideas and answer live in its FastChant state, not in Idea rows:
      // count them (and find the answer, and whether you added one) in the database.
      const fastIds = deliberations.filter(d => d.chantMode === 'fast').map(d => d.id)
      const fast = new Map<string, { ideas: number; champion: string | null; mine: boolean }>()
      if (fastIds.length) {
        const rows = await prisma.$queryRaw<{ id: string; ideas: number; champion: string | null; mine: boolean }[]>`
          SELECT f."deliberationId" AS id,
            (SELECT count(*)::int FROM jsonb_array_elements(f.state->'ideas') e WHERE NOT (e ? 'slotOf')) AS ideas,
            (SELECT e->>'text' FROM jsonb_array_elements(f.state->'ideas') e WHERE e->>'id' = f.state->>'champion' LIMIT 1) AS champion,
            EXISTS (SELECT 1 FROM jsonb_array_elements(f.state->'ideas') e WHERE e->'by'->>'id' = ${userId ?? ''}) AS mine
          FROM "FastChant" f WHERE f."deliberationId" = ANY(${fastIds})`
        for (const r of rows) fast.set(r.id, { ideas: r.ideas, champion: r.champion, mine: r.mine })
      }

      return deliberations.map(d => {
        const f = fast.get(d.id)
        const voteCount = d.cells.filter(c => c.tier === d.currentTier).reduce((sum, c) => sum + c.participants.length, 0)
        const { cells: _cells, ...rest } = d
        return {
          ...rest,
          voteCount,
          viewerCount: viewerCounts[d.id] || 0,
          champion: f ? (f.champion ? { text: f.champion } : null) : d.ideas[0] || null,
          ...(f && { _count: { ...d._count, ideas: f.ideas } }),
          userHasUpvoted: upvotedIds.has(d.id),
          userStatus: f && userStatusMap.get(d.id) ? { ...userStatusMap.get(d.id), hasSubmittedIdea: f.mine } : userStatusMap.get(d.id) || null,
        }
      })
    })

    return NextResponse.json(result)
  } catch (error) {
    console.error('Error fetching deliberations:', error)
    return NextResponse.json({ error: 'Failed to fetch deliberations' }, { status: 500 })
  }
}

// POST /api/deliberations - Create a new deliberation
export async function POST(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions)

    if (!session?.user?.email) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const user = await prisma.user.findUnique({
      where: { email: session.user.email },
    })

    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    if (isTempUser(user)) {
      return NextResponse.json({ error: 'Sign in to create chants', code: 'TEMP_ACCOUNT' }, { status: 403 })
    }

    const body = await req.json()
    const {
      question,
      description,
      context,
      organization,
      isPublic = true,
      tags = [],
      discussionDurationMs,
      accumulationEnabled,
      continuousFlow,
      supermajorityEnabled,
      ideaGoal,
      memberGoal,
      allowAI,
      chantMode,
      // Community integration
      communityId,
      communityOnly,
      // Podium context (on-ramp linking)
      podiumContextId,
    } = body

    if (!question?.trim()) {
      return NextResponse.json({ error: 'Question is required' }, { status: 400 })
    }

    // Validate ideaGoal for AI chants — must be a multiple of cellSize
    if (allowAI && ideaGoal && chantMode !== 'fast') {
      const cs = 5 // default cellSize
      if (ideaGoal % cs !== 0) {
        return NextResponse.json({
          error: `ideaGoal must be a multiple of ${cs} for AI chants. Try ${Math.ceil(ideaGoal / cs) * cs}.`,
        }, { status: 400 })
      }
    }

    // Validate context — allow up to one link, max 2000 chars
    if (context && typeof context === 'string') {
      if (context.trim().length > 2000) {
        return NextResponse.json({ error: 'Context too long (max 2000 characters)' }, { status: 400 })
      }
      const urlMatches = context.match(/https?:\/\/[^\s]+/gi) || []
      if (urlMatches.length > 1) {
        return NextResponse.json({ error: 'Context allows at most one link' }, { status: 400 })
      }
    }

    // Private chants require a paid subscription
    const effectivelyPrivate = isPublic === false || (communityOnly && communityId)
    if (effectivelyPrivate) {
      const adminUser = await isAdmin(session.user.email)
      if (!adminUser) {
        const tier = user.subscriptionTier || 'free'
        if (tier === 'free') {
          return NextResponse.json({
            error: 'PRO_REQUIRED',
            message: 'Upgrade to Pro to create private chants',
          }, { status: 403 })
        }
      }
    }

    // Verify community membership and posting permission if communityId provided
    if (communityId) {
      const [membership, community] = await Promise.all([
        prisma.communityMember.findUnique({
          where: { communityId_userId: { communityId, userId: user.id } },
        }),
        prisma.community.findUnique({
          where: { id: communityId },
          select: { postingPermission: true },
        }),
      ])
      if (!membership) {
        return NextResponse.json({ error: 'You must be a member of this community' }, { status: 403 })
      }
      if (community?.postingPermission === 'admins' && membership.role === 'MEMBER') {
        return NextResponse.json({ error: 'Only community admins and owners can create deliberations in this community' }, { status: 403 })
      }
    }

    // Clean and validate tags
    const cleanTags = Array.isArray(tags)
      ? tags.map((t: string) => t.trim().toLowerCase()).filter((t: string) => t.length > 0).slice(0, 5)
      : []

    // Validate podium context if provided
    if (podiumContextId) {
      const podium = await prisma.podium.findUnique({
        where: { id: podiumContextId },
        select: { id: true },
      })
      if (!podium) {
        return NextResponse.json({ error: 'Linked podium not found' }, { status: 404 })
      }
    }

    // Generate a short, readable invite code
    const inviteCode = crypto.randomUUID().replace(/-/g, '').slice(0, 16)

    // Synthesis mode is admin-only
    const isAdminUser = await isAdmin(session.user.email)

    // All chants are facilitator-controlled — no timers
    const deliberation = await prisma.deliberation.create({
      data: {
        question: question.trim(),
        description: description?.trim() || null,
        context: context?.trim() || null,
        organization: organization?.trim() || null,
        isPublic,
        inviteCode,
        tags: cleanTags,
        creatorId: user.id,
        votingTimeoutMs: 0,
        discussionDurationMs: 0, // No discussion timers
        submissionEndsAt: null, // No submission deadline
        accumulationEndsAt: null, // No accumulation deadline
        ...(accumulationEnabled !== undefined && { accumulationEnabled }),
        ...(continuousFlow !== undefined && { continuousFlow }),
        ...(supermajorityEnabled !== undefined && { supermajorityEnabled }),
        // Goal-based auto-start
        ...(ideaGoal && { ideaGoal }),
        ...(memberGoal && { memberGoal }),
        ...(allowAI !== undefined && { allowAI: Boolean(allowAI) }),
        ...(chantMode === 'synthesis' && isAdminUser && { chantMode: 'synthesis' }),
        // fast = Dockstar's Factory Chant: its goal lives in the FastChant state, not ideaGoal
        ...(chantMode === 'fast' && { chantMode: 'fast', ideaGoal: null, memberGoal: null, continuousFlow: false, accumulationEnabled: false }),
        ...(chantMode === 'fast' && { fastChant: { create: { state: newFastState(fastSettingsOf(body), Date.now()) as unknown as Prisma.InputJsonValue } } }),
        // Community integration
        ...(communityId && { communityId }),
        ...(communityOnly && communityId && { isPublic: false }),
        // Podium context (on-ramp linking)
        ...(podiumContextId && { podiumContextId }),
        members: {
          create: {
            userId: user.id,
            role: 'CREATOR',
          },
        },
      },
    })

    // Notify followers (fire-and-forget)
    prisma.follow.findMany({
      where: { followingId: user.id },
      select: { followerId: true, follower: { select: { email: true, emailSocial: true } } },
    }).then(async (followers) => {
      if (followers.length === 0) return
      const userName = user.name || 'Someone'

      // Create in-app notifications
      await prisma.notification.createMany({
        data: followers.map(f => ({
          userId: f.followerId,
          type: 'FOLLOWED_NEW_DELIB',
          title: `${userName} created a new deliberation`,
          body: deliberation.question,
          deliberationId: deliberation.id,
        })),
      })

      // Send emails (only to followers with emailSocial enabled)
      const emailFollowers = followers.filter(f => f.follower.emailSocial)
      if (emailFollowers.length > 0) {
        const template = followedNewDelibEmail({
          userName,
          question: deliberation.question,
          deliberationId: deliberation.id,
        })
        await Promise.allSettled(
          emailFollowers.map(f => sendEmail({ to: f.follower.email, ...template }))
        )
      }
    }).catch(() => {})

    return NextResponse.json(deliberation, { status: 201 })
  } catch (error) {
    console.error('Error creating deliberation:', error)
    return NextResponse.json({ error: 'Failed to create deliberation' }, { status: 500 })
  }
}
