import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { resolveSimulatorUser } from '@/lib/simulator-auth'
import { startVotingPhase } from '@/lib/voting'
import { startSynthesisTier } from '@/lib/synthesis'
import { refuseFast } from '@/lib/fast-chant/guard'

// POST /api/deliberations/[id]/start-voting - Transition to voting phase
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    { const fast = await refuseFast(id); if (fast) return fast }
    // web session, or a partner member's embed/plugin token (one gate: lib/simulator-auth)
    const who = await resolveSimulatorUser(req)
    const session = who.authenticated && who.user.email ? { user: { email: who.user.email } } : null

    if (!session?.user?.email) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const user = await prisma.user.findUnique({
      where: { email: session.user.email },
    })

    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    const deliberation = await prisma.deliberation.findUnique({
      where: { id },
    })

    if (!deliberation) {
      return NextResponse.json({ error: 'Deliberation not found' }, { status: 404 })
    }

    // Only creator can start voting
    if (deliberation.creatorId !== user.id) {
      return NextResponse.json({ error: 'Only the creator can start voting' }, { status: 403 })
    }

    // Synthesis chants use startSynthesisTier instead of classic voting
    if (deliberation.chantMode === 'synthesis') {
      const synthResult = await startSynthesisTier(id)
      return NextResponse.json({
        success: true,
        message: `Synthesis tier started with ${synthResult.cells.length} cells`,
        cells: synthResult.cells,
      })
    }

    const result = await startVotingPhase(id)

    // Return error status if voting didn't start
    if (!result.success) {
      return NextResponse.json({ error: result.message, reason: result.reason }, { status: 400 })
    }

    return NextResponse.json(result)
  } catch (error) {
    console.error('Error starting voting:', error)
    const message = error instanceof Error ? error.message : 'Failed to start voting'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
