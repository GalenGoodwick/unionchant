# Factory Chant — people flow (engine v6 spec)

Galen's design, Oct 1–2 2026: the idea goal must be reached to start; tier 1 is wrapped up before tier 2; the batch with the fewest tables is dealt first; and (Oct 2) people move to a new table **on their own as soon as they lock in** — nobody waits for a whole group. The engine (`src/app/dockstar/moec.ts`) is built to this spec; everything here is pure logic with node tests; the server and panel follow it.

**First thing anyone sees** (join links too): the three moves — drop the ★ on open space, drop it on something, swipe to move — then the message.

**What it is:** the Factory Chant — a social matchmaking process that helps a crowd find its base commonality (co-linearity). No parties, no sides: ideas compete, not people. What comes out is called a **constellation**: not right or wrong, something real that most of them share. Nobody has to accept it. That message is the first thing seen on arrival.

## Words

- **Idea** — a submitted answer. Several per person, at least 30 seconds apart.
- **Batch** — a set of 2–4 ideas that compete, plus the **wildcard** (W), a fifth place; one winner comes out of it, always one.
- **Table** — ~5 people who sit together for the whole chant. One chat room. Batches are **dealt** to a table one after another, and the table judges each.
- **Cell** — one table's judgment of one batch: its seats and its votes. Votes don't lock: points stay adjustable until the batch is decided.
- **Tier** — a round. Tier 1 batches hold submitted ideas; tier t+1 batches hold tier t's winners — *a tier is the winning ideas from the last round*. The first time someone's table gets a tier-2 batch, a card says so.
- **Roster** — the people in this chant. **Present** = a device input in the last 2 minutes. **Who counts** = present and took part (wrote an idea or voted).

## The two phases

1. **Gathering ideas.** The creator sets an idea goal (or none). Anyone adds ideas, one every 30 seconds, until the goal is reached. Everyone can watch the ideas coming in (◭). Nothing is voted on yet: ideas written independently come out more varied.
2. **Processing ideas.** Voting starts when the goal is reached — or when the facilitator **shifts from gathering to processing** (closes submissions, 15-second grace). Tier 1 is then planned from a known count: even batches of 3–4, no tails, no catch-up (25 → 7 batches · 2 · 1).

## Tables and seating — people flow

- **A table** is one batch and the people judging it right now: up to five seats, one chat room. **Lock in and take your next table at once** — the flashing "next table ▸" bar; your vote stays at the old table and can move until that batch decides.
- **Your next table:** a table with a seat free first (tables fill to five before another opens), else the batch with the fewest tables — **lowest tier first** (tier 1 is wrapped up before tier 2), oldest first. Never a batch whose ideas you judged in that tier, never one you are already in. Your own idea, and ideas you judged in an earlier tier, are **avoided, not forbidden**.
- **The range.** A batch may have `ceil(people who count ÷ 5 ÷ batches planned in its tier)` tables, at least one; all its tables tally together. The final's tier plans one batch, so the final gets a table for everyone.
- **A table is done** when everyone at it has voted and it is full — or nobody who counts could still join it (so people arriving one at a time still fill a table to five, and a table of one or two decides once the room has emptied).
- **A seat without a vote goes** after two minutes without input; a table nobody sat at goes with it. **Leaving** gives up an unvoted seat.
- **The trail.** The strip under the title — right to left, newest at the right — is every table you have sat at. Tap one, or swipe right, to look back: its ideas, your points, the tally once decided, its room (you can still talk there, and move your points while it is open). Swipe left to come forward.

## When a batch decides — no clock

It needs at least one vote, and then: every table of it is **done**, and it has had the tables it may have — or no one who counts is left to take it. Or someone who voted there **calls it** (the move-along button): people still choosing get the 15-second notice, and their votes count. Then: one winner goes up in the batch's place; when the next tier's batch has its planned ideas it forms; one idea left at the top = the constellation.

## The wildcard (W) — the fifth place

- At tier 1 it starts empty. Above tier 1 it is filled **first with ties** (an idea that tied for first in its batch below and didn't take the place; more ties than places → what each has earned so far, then chance), **then with runners-up by points**. Each idea is dealt once. It sits as a copy; the original stays out.
- **It can always be rewritten.** Anyone at a table judging the batch can propose a new text (one each; none while a batch is being completed). A proposal is a chat entry at every table of the batch at once; say yes, or ignore it. Yes from more than half the batch's live people (never below what it was when proposed) makes it the wildcard's text; a later one can replace it. A batch never waits for a proposal.
- **Points** stay with the wildcard when its text changes; backers are told and can move them. The wildcard needn't be opened to lock in.
- If it wins, its text goes up as an idea.

## The final and the result

A tie below the final sends one idea up (former points, then chance); the others go to wildcard places. **A tie in the final stands.** The result card shows the final batch in order of points — the top five — headed **the constellation**, with a shared first place shown as a tie, and the line: not right or wrong — something real in common; you don't have to accept it.

## What people see

- **Gathering:** the idea box (several ideas, 30 s apart), the ideas coming in, how many to the goal.
- **Sorting:** the sit bar (flashes orange slowly) — "click here to sit at a table", then "your vote is in · next table ▸" after every lock-in; at a table: *your table · batch N of M · tier T*, who has locked in and who is choosing, the places A B C D W (they pulse gold once when a batch lands), the slider, lock in, call it; the table's room; the trail strip; between tables, the ring and what the tier is doing.
- **The map (◭):** the whole structure, tier by tier; the ideas coming in while gathering.
- **The facilitator (⚙):** a dashboard that says **what is happening** and **what to do next** — or that waiting is right (people are choosing) — above every batch's state. Tools: shift from gathering to processing (15 s grace) · complete a batch with the votes it has (15 s grace) · give facilitator control. The creator's device always facilitates. Cues after a quiet minute, wherever they are in the city.

## Special cases

1 idea wins outright · 2–4 ideas are one batch, the final · no goal: the facilitator's shift starts it · a table of one or two decides once nobody else who counts could join, so a chant can be run through by one person.

## Checks

`npm test` (engine rules) · `npm run fuzz` (random steps, rules checked after each) · `npm run scenario` (77 of 100, 58 stay) · `npm run quality` (does the true best idea win) · `npm run test:slow` (777 of 3125) · `npm run attack` (hostile requests, needs the dev server).
