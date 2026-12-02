import { NextRequest, NextResponse } from 'next/server'
import { resolveSimulatorUser } from '@/lib/simulator-auth'
import { prisma } from '@/lib/prisma'
import { cached } from '@/lib/cache'
import { recordView, removeView } from '@/lib/viewers'
import { checkDeliberationAccess } from '@/lib/privacy'

const FCFS_CELL_SIZE = 5

// GET /api/deliberations/[id]/status — Unified chant status
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const auth = await resolveSimulatorUser(req)
    const userId = auth.authenticated ? auth.user.id : null
    const userEmail = auth.authenticated ? auth.user.email : null

    // Private chant access control — returns 404 to avoid leaking existence
    const access = await checkDeliberationAccess(id, userEmail)
    if (!access.allowed) {
      return NextResponse.json({ error: 'Chant not found' }, { status: 404 })
    }

    // Record viewer presence (outside cache — fires every poll)
    recordView(id, userId || req.headers.get('x-forwarded-for') || 'anon')

    const body = await cached(`status:${id}:${userId || 'anon'}`, 3_000, async () => {
      // Single parallel fan-out: main query + votedTiers
      const [deliberation, votedParticipations, allParticipations, myIdea] = await Promise.all([
        prisma.deliberation.findUnique({
          where: { id },
          include: {
            creator: { select: { id: true, name: true } },
            ideas: {
              orderBy: { totalXP: 'desc' },
              select: {
                id: true, text: true, status: true, tier: true,
                totalXP: true, totalVotes: true, isChampion: true,
                author: { select: { id: true, name: true } },
              },
            },
            cells: {
              orderBy: { createdAt: 'asc' },
              select: {
                id: true, tier: true, status: true, createdAt: true,
                dynamicStatus: true, autoCompleteAt: true,
                batchId: true, // Model A: batch FK
                batch: true, // legacy batch number
                batchRef: { // Model A: batch data
                  select: {
                    id: true,
                    batchNumber: true,
                    status: true,
                    _count: { select: { ideas: true } },
                  },
                },
                _count: { select: { participants: true, votes: true } },
                participants: {
                  select: { status: true },
                },
                ideas: {
                  select: {
                    idea: {
                      select: {
                        id: true, text: true, totalXP: true, status: true,
                        author: { select: { id: true, name: true } },
                      },
                    },
                  },
                },
              },
            },
            podiumContext: {
              select: { id: true, title: true },
            },
            members: userId ? {
              where: { userId },
              select: { id: true },
              take: 1,
            } : undefined,
            _count: { select: { members: true, ideas: true } },
          },
        }),
        userId
          ? prisma.cellParticipation.findMany({
              where: { userId, status: 'VOTED', cell: { deliberationId: id } },
              select: { cell: { select: { tier: true } } },
            })
          : Promise.resolve([]),
        userId
          ? prisma.cellParticipation.findMany({
              where: { userId, cell: { deliberationId: id } },
              select: { cellId: true },
            })
          : Promise.resolve([]),
        userId
          ? prisma.idea.findFirst({
              where: { deliberationId: id, authorId: userId },
              select: { id: true, text: true },
              orderBy: { createdAt: 'desc' },
            })
          : Promise.resolve(null),
      ])

      if (!deliberation) return null

      // Per-tier XP breakdown for each idea
      const tierXPDetailed = await prisma.$queryRaw<{ ideaId: string; tier: number; xp: bigint }[]>`
        SELECT v."ideaId", c."tier", COALESCE(SUM(v."xpPoints"), 0) as xp
        FROM "Vote" v JOIN "Cell" c ON v."cellId" = c."id"
        WHERE c."deliberationId" = ${id}
        GROUP BY v."ideaId", c."tier"
        ORDER BY c."tier" ASC
      `
      const tierXPMap: Record<string, Record<number, number>> = {}
      for (const row of tierXPDetailed) {
        if (!tierXPMap[row.ideaId]) tierXPMap[row.ideaId] = {}
        tierXPMap[row.ideaId][row.tier] = Number(row.xp)
      }

      // FCFS progress
      let fcfsProgress: Record<string, unknown> | null = null
      if (deliberation.allocationMode === 'fcfs' && deliberation.phase === 'VOTING') {
        const tierCells = deliberation.cells.filter(c => c.tier === deliberation.currentTier)
        const completedCells = tierCells.filter(c => c.status === 'COMPLETED').length
        const currentCell = tierCells.find(c => c.status === 'VOTING')

        const currentVoted = currentCell?.participants.filter(p => p.status === 'VOTED').length || 0
        const currentActive = currentCell?.participants.filter(p => p.status === 'ACTIVE').length || 0
        const currentMembers = currentVoted + currentActive

        fcfsProgress = {
          currentCellIndex: completedCells,
          totalCells: tierCells.length,
          currentCellVoters: currentVoted,
          votersNeeded: currentMembers,
          completedCells,
          currentCellIdeas: currentCell?.ideas.map(ci => ({
            id: ci.idea.id,
            text: ci.idea.text,
            author: { id: ci.idea.author.id, name: ci.idea.author.name || 'Member' },
          })),
        }
      }

      const votedTiers = [...new Set(votedParticipations.map(v => v.cell.tier))].sort((a, b) => a - b)

      // Model A: Compute batch cell counts (total/completed per batchId)
      const batchCellCounts = new Map<string, { total: number; completed: number }>()
      for (const cell of deliberation.cells) {
        if (!cell.batchId) continue
        const existing = batchCellCounts.get(cell.batchId) || { total: 0, completed: 0 }
        existing.total++
        if (cell.status === 'COMPLETED') existing.completed++
        batchCellCounts.set(cell.batchId, existing)
      }

      return {
        id: deliberation.id,
        question: deliberation.question,
        description: deliberation.description,
        phase: deliberation.phase,
        chantMode: deliberation.chantMode || 'classic',
        allocationMode: deliberation.allocationMode,
        continuousFlow: deliberation.continuousFlow,
        multipleIdeasAllowed: deliberation.multipleIdeasAllowed,
        submissionsClosed: deliberation.submissionsClosed,
        currentTier: deliberation.currentTier,
        memberCount: deliberation._count.members,
        ideaCount: deliberation._count.ideas,
        creator: deliberation.creator,
        champion: deliberation.championId
          ? deliberation.ideas.find(i => i.id === deliberation.championId)
          : null,
        ideas: deliberation.ideas.map(idea => ({
          ...idea,
          xpPerTier: tierXPMap[idea.id] || {},
        })),
        cells: deliberation.cells.map(c => {
          const votedCount = c.participants.filter(p => p.status === 'VOTED').length
          const activeCount = c.participants.filter(p => p.status === 'ACTIVE').length

          // Model A: Add batch context
          const batchContext = c.batchId ? {
            batchId: c.batchId,
            batchNumber: c.batchRef?.batchNumber ?? c.batch ?? 0,
            batchStatus: c.batchRef?.status ?? null,
            totalCells: batchCellCounts.get(c.batchId)?.total ?? 1,
            completedCells: batchCellCounts.get(c.batchId)?.completed ?? 0,
            ideasInBatch: c.batchRef?._count.ideas ?? c.ideas.length,
          } : null

          return {
            ...c,
            batchRef: undefined, // strip relation, replaced by batch context below
            batch: batchContext, // Model A: structured batch data
            ideas: c.ideas.map(ci => ci.idea),
            participants: undefined, // strip raw list
            votedCount,
            memberCount: votedCount + activeCount,
          }
        }),
        fcfsProgress,
        hasVoted: votedTiers.includes(deliberation.currentTier),
        votedTiers,
        isMember: !!(deliberation.members && deliberation.members.length > 0),
        viewerId: userId, // who asked (web session or a partner member's token) — the screen's "is this the creator"
        createdAt: deliberation.createdAt,
        inviteCode: deliberation.inviteCode,
        accumulationEnabled: deliberation.accumulationEnabled,
        ideaGoal: deliberation.ideaGoal,
        memberGoal: deliberation.memberGoal,
        podiumContext: deliberation.podiumContext || null,
        myCellIds: allParticipations.map(p => p.cellId),
        myIdea: myIdea ? { id: myIdea.id, text: myIdea.text } : null,
      }
    })

    if (!body) {
      return NextResponse.json({ error: 'Chant not found' }, { status: 404 })
    }

    return NextResponse.json(body)
  } catch (error) {
    console.error('Error getting chant status:', error)
    return NextResponse.json({ error: 'Failed to get status' }, { status: 500 })
  }
}

// POST /api/deliberations/[id]/status — Deregister viewer (sendBeacon on page leave)
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  const auth = await resolveSimulatorUser(req)
  const userId = auth.authenticated ? auth.user.id : null
  const viewerKey = userId || req.headers.get('x-forwarded-for') || 'anon'
  removeView(id, viewerKey)
  return NextResponse.json({ ok: true })
}
