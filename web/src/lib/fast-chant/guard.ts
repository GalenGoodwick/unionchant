import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'

// The classic engine's routes (ideas, start voting, cells, votes, tiers) must never write
// classic rows into a fast chant — its whole state lives in FastChant. They call this first.
export async function refuseFast(deliberationId: string): Promise<NextResponse | null> {
  const d = await prisma.deliberation.findUnique({ where: { id: deliberationId }, select: { chantMode: true } })
  if (d?.chantMode !== 'fast') return null
  return NextResponse.json({ error: 'This is a fast chant — use /api/deliberations/' + deliberationId + '/fast', fast: true }, { status: 409 })
}
