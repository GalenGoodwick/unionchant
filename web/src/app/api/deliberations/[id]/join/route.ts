import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { resolveSimulatorUser } from '@/lib/simulator-auth'
import { checkRateLimit } from '@/lib/rate-limit'
import { startVotingPhase, addLateJoinerToCell } from '@/lib/voting'
import { trackEvent } from '@/lib/funnel'
import { checkDeliberationAccess } from '@/lib/privacy'

// POST /api/deliberations/[id]/join - Join a deliberation
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    // web session, or a partner member's embed/plugin token (one gate: lib/simulator-auth)
    const who = await resolveSimulatorUser(req)
    const session = who.authenticated && who.user.email ? { user: { email: who.user.email } } : null

    if (!session?.user?.email) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const limited = await checkRateLimit('join', session.user.email)
    if (limited) {
      return NextResponse.json({ error: 'Too many requests. Try again later.' }, { status: 429 })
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

    // A fast chant seats people itself (src/lib/fast-chant): joining only records membership
    if (deliberation.chantMode === 'fast') {
      if (!deliberation.isPublic && !(await checkDeliberationAccess(id, session.user.email)).allowed) {
        return NextResponse.json({ error: 'Deliberation not found' }, { status: 404 })
      }
      await prisma.deliberationMember.upsert({
        where: { deliberationId_userId: { deliberationId: id, userId: user.id } },
        update: {},
        create: { deliberationId: id, userId: user.id, role: 'PARTICIPANT' },
      })
      return NextResponse.json({ joined: true, fast: true })
    }

    // Completed chants cannot be joined
    if (deliberation.phase === 'COMPLETED') {
      return NextResponse.json({ error: 'This chant has already completed' }, { status: 400 })
    }

    // Private deliberations cannot be joined directly — must use invite link
    if (!deliberation.isPublic) {
      return NextResponse.json({ error: 'This chant requires an invite link to join' }, { status: 403 })
    }

    // Check if AI agents are allowed
    if (!deliberation.allowAI && user.isAI) {
      return NextResponse.json({ error: 'This chant does not allow AI agents' }, { status: 403 })
    }

    // Check if already a member
    const existingMembership = await prisma.deliberationMember.findUnique({
      where: {
        deliberationId_userId: {
          deliberationId: id,
          userId: user.id,
        },
      },
    })

    if (existingMembership) {
      // If voting and user has no cell, try to assign them
      if (deliberation.phase === 'VOTING' && !(deliberation.continuousFlow && deliberation.allocationMode === 'fcfs')) {
        const cellCount = await prisma.cellParticipation.count({
          where: { userId: user.id, cell: { deliberationId: id, status: 'VOTING' } },
        })
        if (cellCount === 0) {
          try {
            const result = await addLateJoinerToCell(id, user.id)
            if (result.success) {
              return NextResponse.json({ message: 'Already a member', assignedCell: result.cellId })
            }
          } catch {}
        }
      }
      return NextResponse.json({ message: 'Already a member' })
    }

    // Join the deliberation
    const membership = await prisma.deliberationMember.create({
      data: {
        deliberationId: id,
        userId: user.id,
        role: 'PARTICIPANT',
      },
    })

    // Auto-start voting if member goal is met (event mode)
    if (deliberation.phase === 'SUBMISSION' && deliberation.memberGoal) {
      const memberCount = await prisma.deliberationMember.count({
        where: { deliberationId: id },
      })
      if (memberCount >= deliberation.memberGoal) {
        const ideaCount = await prisma.idea.count({
          where: { deliberationId: id },
        })
        // Need at least 2 ideas to start voting
        if (ideaCount >= 2) {
          try {
            await startVotingPhase(id)
            console.log(`[JOIN] Member goal ${deliberation.memberGoal} reached — auto-started voting`)
            return NextResponse.json({ ...membership, autoStarted: true }, { status: 201 })
          } catch (err) {
            console.error('[JOIN] Failed to auto-start voting on member goal:', err)
          }
        }
      }
    }

    // Handle based on deliberation phase
    // For continuous flow FCFS, skip late-joiner assignment here — /enter handles multi-cell
    let roundFull = false
    if (deliberation.phase === 'VOTING' && !(deliberation.continuousFlow && deliberation.allocationMode === 'fcfs')) {
      // Late joiner - add them to an existing cell so they can participate
      try {
        const result = await addLateJoinerToCell(id, user.id)
        if (result.success) {
          console.log(`[JOIN] Late joiner ${user.id} added to cell ${result.cellId}`)
        } else if (result.reason === 'ROUND_FULL') {
          console.log(`[JOIN] Round full for late joiner ${user.id} — will participate next tier`)
          roundFull = true
        }
      } catch (err) {
        console.error('Failed to add late joiner to cell:', err)
        // Don't fail the join - they're still a member, just not in a cell yet
      }
    }

    trackEvent('join', { userId: user.id, deliberationId: id })

    return NextResponse.json({ ...membership, roundFull }, { status: 201 })
  } catch (error) {
    console.error('Error joining deliberation:', error)
    return NextResponse.json({ error: 'Failed to join deliberation' }, { status: 500 })
  }
}
