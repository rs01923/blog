---
layout: post
title: "Entity Interpolation in Minecraft 26.3"
date: 2026-12-02 00:00:00 +0000
tags: [meta]
description: "How 26.3 changed entity interpolation, why it broke reach checks, and how my anticheat tracks it now."
---

> **disclaimer:** everything here is my own findings from reading the client code and testing it with my own anticheat. its not official info from mojang, and i could be wrong about some of it

## Why does this matter?

reach checks need to know where the client thinks the entity is when you hit it. not where the server has it, not where the last packet said it was, but where it actually is on the client's screen at that tick. if you get that wrong you either false flag legit players or let reach through

for years this was pretty simple. 26.3 made it a lot harder

## How it used to work

from 1.8 all the way to 26.2 every entity movement packet just sets a new target, and the client moves the entity towards it over a fixed number of ticks (3 for players). if another packet comes in the client throws away the old lerp and starts again from wherever the entity is right now

so for the anticheat you only ever had to care about 2 things, the old target and the new target, and how many ticks of lerp were left. you could build a small box covering every position the entity could be at and check against that

## What 26.3 changed

26.3 replaced this with `SteppedInterpolationHandler` for every living entity. movement packets now carry a list of steps, each step is a position and how many ticks it should take to get there. instead of replacing the old target, each packet adds its steps to the end of a queue

the client walks through that queue one step at a time. if the queue gets long it speeds up a bit to catch up, but it does it slowly, so the entity on your screen can be several ticks behind the newest packet

this is the part that matters, straight from the 26.3 client:

```java
private void advance(float ticks, final int interpolationSteps) {
    float targetSpeed = Math.max(this.remainingTicks / interpolationSteps, 1.0F);
    this.interpolationSpeed = Mth.lerp(1.0F / interpolationSteps, this.interpolationSpeed, targetSpeed);
    if (ticks * this.interpolationSpeed < this.remainingTicks) {
        ticks *= this.interpolationSpeed;
    } else {
        ticks = this.remainingTicks;
        this.interpolationSpeed = 1.0F;
    }

    this.currentStepTicks += ticks;
    this.remainingTicks -= ticks;
}
```

the speed depends on how much is left in the queue, and how much is left depends on every packet before it. one packet arriving a tick early or late changes the speed for every tick after it, so you cant just take the old and new target anymore. you have to actually replay the whole thing

a few other things the handler does:

- a position sync more than 64 blocks away snaps the entity instead of interpolating (`distanceToSqr(pos) > 4096.0` in `handleEntityPositionSync`)
- if the entity gets moved by something else while interpolating (like a push) the client tries to shift the whole queue by that much, but only if the shifted box doesnt hit any blocks. the server has no idea if it did
- while its still interpolating, a packet with the same target only does anything if the rotation changed, and sometimes you dont know the rotation the client had

## Why 26.3 looks choppy

if you played 26.3 you probably noticed players looking a bit jittery compared to 26.2. thats not just you, its [MC-311974](https://bugs.mojang.com/browse/MC/issues/MC-311974)

26.2 still used the old `InterpolationHandler`, which was hard coded to 3 ticks (`DEFAULT_INTERPOLATION_STEPS = 3`). the new handler in 26.3 uses the entity type's update interval instead

```java
// 26.2
this(entity, 3, null);

// 26.3
super(entity, entity.getType().updateInterval());
```

the problem is a player's update interval is 2, so players went from 3 ticks to 2. most mobs use the default update interval of 3 so they didnt change, its mainly players (and a couple of others like allays and mannequins). the old value was basically the update interval + 1, the extra tick gave the client some slack so the next packet would usually arrive before it ran out of steps. without it the client hits the end of the queue, the entity stops for a moment, then the next packet comes in and it starts moving again. thats the stutter

heres what that looks like. i ran the same packets through both versions of the client math, a player moving in a straight line with the server sending a packet every 2 ticks, and one packet showing up a tick late

![26.2 vs 26.3 interpolation]({{ "/assets/images/26-3-entity-interpolation/interpolation-26-2-vs-26-3.svg" | relative_url }})

on 26.2 the late packet barely does anything, the lerp still has a tick left so the entity just slows down a little. on 26.3 the queue is already empty when the packet should have arrived, so the entity sits still for a full tick and then carries on. at 20 ticks a second thats exactly the little hitch you see on players

the server side makes it worse too. it can send really small steps of only 1 or 2 ticks, so any packet that arrives a bit late shows up straight away as a little jump

it got fixed in 26.4 snapshot 7 and players interpolate over 3 ticks again. people in the comments still think its not as smooth as before, but the step count is back to what it was

for an anticheat this is just another thing to get right. the interpolation steps feed straight into the `advance` math above, so if you assume 3 like every version before it your positions for a 26.3 player are off. you have to use whatever the client actually uses for that entity type on that version. in my anticheat thats 2 for players, allays and mannequins and 3 for every other living entity

## Why mojang, why

ok small rant

i kind of get why they did it... if the server is now sending you the exact steps an entity took, it makes sense on paper for the client to interpolate over the same interval the server sends at. thats my guess anyway, mojang never really explains this stuff

but entity interpolation has worked basically the same way since before 1.8, it was 3 ticks for over a decade and nobody was complaining about it. then 26.3 rewrites the whole thing, and the first thing anyone notices is players looking worse than they did in 26.2. thats the one entity you look at the most in pvp

and the reason is a single number. the old 3 wasnt random, it was the update interval plus one tick of slack. tie it to the update interval and the slack is gone for players, and someone playing on anything other than perfect ping sees the stutter straight away. it went through snapshots, pres and a full release like that and it took until 26.4 snapshot 7 to put it back

it also means every anticheat, every mod and every proxy that cares where entities are on the client had to go and rewrite their tracking for a change that made the game look worse for a whole release. i spent way more time on this than i want to admit, and part of that was matching a bug that was going to get reverted anyway

rant over

## Modern clients on a 1.8 server

my anticheat reads packets before ViaVersion so it sees exactly what the client got. a 1.8 server doesnt know about steps at all, so Via turns every move into a packet with one step and a fixed tick count (3 in the version im on, newer Via uses 2 for players)

the 1.8 server also sends a full teleport every time an entity's on ground changes, which Via turns into an `ENTITY_POSITION_SYNC` so you get a lot more packets going into that queue than you would on a modern server

## When does the client actually get the packet?

this is the other half of the problem. the server knows when it sent a packet, but it has no idea when the client actually handled it. your ping isnt constant, packets get bundled together, the client can lag for a frame. if you just guess "ping / 50 ticks later" you will be wrong a lot

### pings and pongs

the way every modern anticheat solves this is with ping packets (on 1.8 its the transaction / window confirmation packet, same idea). the server sends a ping with an id and the client sends a pong back with that same id the moment it handles it

the important part is that minecraft runs on TCP and the client handles packets in the order they came in. so if the server sends

```
ping 1
entity move
ping 2
```

then when pong 1 comes back the client has handled everything before ping 1, and when pong 2 comes back it has handled the move too. you dont need to know the latency at all, the pongs tell you exactly where the client is in the packet stream

### pre and post

so for every entity move the anticheat makes sure theres a ping right before it and a ping right after it. i call these pre and post

the server sends them in this order: `pre` → `entity move` → `post`

| pongs back | has the client applied the move? |
|---|---|
| none yet | no, definitely not |
| `pre` only | maybe, it could go either way |
| `pre` and `post` | yes, definitely |

that middle part is the whole problem. between pre and post you just dont know, so both have to be allowed

![ping pre and post]({{ "/assets/images/26-3-entity-interpolation/ping-pre-post.svg" | relative_url }})

the red line is the problem. if the client runs a tick after handling pre but before post, that tick may or may not have the move applied

in the anticheat it looks like this, each move queues one task for pre and one for post

```java
Runnable pre = () -> {
    entity.beginInterpolation(target, hasPosition, yaw, pitch, path, false);
};

Runnable post = () -> {
    entity.finishInterpolation(target);
};

connectionProcessor.confirmUsingPre(pre);
connectionProcessor.confirmUsingPost(post);
```

`confirmUsingPre` runs the task when the pong for the last ping sent before the move comes back. `confirmUsingPost` runs it when the pong for the next ping after it comes back

`beginInterpolation` adds the move to a list of moves the client might have handled. `finishInterpolation` takes it off that list and applies it to every possible client state for good

### where the pings come from

the anticheat sends a ping at the start of every server tick and another one at the end of it. the server sends all its entity moves during the tick, so they land between those two pings

| point in the server tick | what gets sent |
|---|---|
| start | ping (`pre`) |
| during | entity moves |
| end | ping (`post`) |

so most of the time a move gets its pre and post for free from the tick pings, no extra packets needed

it gets messy when the same entity moves twice before the next ping. both moves would share the same pre and post and you couldnt tell them apart, so the anticheat sends an extra ping before the second one

every move gets its own window that way. you can see it in the debug, every move has its own pre_ping and post_ping

```
[927] [methodName=addEntityRelMove, stage=pre_ping, isPos=true, id=887]
[927] [methodName=addEntityRelMove, stage=post_ping, isPos=true, id=887]
```

the number at the front is the player tick the pong arrived on, so here pre and post both came back on the same tick

### why 26.3 makes this harder

on older versions the window didnt matter that much. the newest packet just replaces the lerp, so you only ever had to allow "old target" and "new target" and you were done

the client handles packets once per frame before running its ticks, and answers pings as it gets to them. that was always true, but on 26.3 it actually matters. if pre and post land in the same frame theres no tick between them and nothing is uncertain. but if they get split over 2 frames the client can run a tick in between, with the move applied or not

and with more than one move in the window it gets worse. with 3 moves waiting, a tick could have 0, 1, 2 or all 3 of them applied. it has to be in order though, the client cant handle move 2 before move 1, so its only ever a prefix of the list

with the queue this really matters, because "applied before tick 5" and "applied before tick 6" give you different speeds and different positions for every tick after that. so the anticheat has to keep all of them

## Tracking every possible client state

so the anticheat keeps a copy of the client's interpolation handler for every way things could have happened. every client tick each copy splits into one per possible number of handled moves, then all of them run the same tick as the client

```java
for (Candidate candidate : this.candidates) {
    List<SteppedReachState> prefixes = List.of(candidate.state());

    for (int handled = candidate.applied(); handled++) {
        for (SteppedReachState prefix : prefixes) {
            ticked.clear();
            prefix.copy().tick(ticked);

            for (SteppedReachState state : ticked) {
                next.add(new Candidate(state, handled));
            }
        }

        if (handled >= this.unconfirmed.size()) {
            break;
        }

        prefixes = this.applyToAll(prefixes, this.unconfirmed.get(handled));
    }
}
```

when post comes back every copy that didnt apply the move yet applies it, and all the copies that ended up in the exact same state get merged. most of the time this stays really small, usually 1 to a few copies

every copy redoes the client's math exactly, same floats and doubles in the same order. so the result isnt a guess, its the exact list of positions the entity could be at on your screen

the attack is picked at the start of the client tick before entities interpolate, so the hit gets checked against the state left by the previous tick. each possible position is its own hitbox, the space between them is never filled in because the entity was never actually there

## Keeping it limited

the number of copies has to be capped, otherwise one laggy player could make it grow forever. this is a spot where its easy to get it wrong

if you handle the cap badly, for example by giving up on the exact copies and falling back to big boxes that cover everything the entity might have done, your reach check can end up way more lenient than it should be. and if it only goes back to exact tracking once the entity stops moving, it might never go back during a fight because the entity never stops moving

so when the copies go over the cap (128) the anticheat cuts the list down and keeps going with exact positions instead. it keeps the furthest copies on every axis so the edges are never lost, then fills the rest with copies spread evenly from one side to the other

```java
private static List<Candidate> bound(Set<Candidate> candidates) {
    if (candidates.size() <= MAX_CANDIDATES) {
        return List.copyOf(candidates);
    }

    List<Comparator<Candidate>> axes = List.of(
        Comparator.comparingDouble(candidate -> candidate.state().getX()),
        Comparator.comparingDouble(candidate -> candidate.state().getY()),
        Comparator.comparingDouble(candidate -> candidate.state().getZ()));
    Set<Candidate> kept = new LinkedHashSet<>();
    double[] spreads = new double[axes.size()];

    for (int axis = 0; axis < axes.size(); axis++) {
        Candidate min = Collections.min(candidates, axes.get(axis));
        Candidate max = Collections.max(candidates, axes.get(axis));

        kept.add(min);
        kept.add(max);
        spreads[axis] = max.state().getAxis(axis) - min.state().getAxis(axis);
    }

    List<Candidate> ordered = new ArrayList<>(candidates);
    ordered.sort(Comparator.comparingDouble(candidate -> candidate.state().getX() * spreads[0]
        + candidate.state().getY() * spreads[1]
        + candidate.state().getZ() * spreads[2]));

    int samples = MAX_CANDIDATES - kept.size();
    int last = ordered.size() - 1;

    for (int sample = 0; sample < samples; sample++) {
        kept.add(ordered.get((int) ((long) sample * last / Math.max(1, samples - 1))));
    }

    return List.copyOf(kept);
}
```

the sort follows the overall direction the copies are spread in, weighted by how far they spread on each axis, so the samples cover the whole range and not just one end of it

there is a small risk here. if the real state gets dropped it could false flag, but since the edges are always kept it would have to be a copy in the middle, on a hit thats already right at the reach limit

there is one case where it does give up. if more than 128 moves are waiting on their post ping at once, theres no sane way to replay every order they could have arrived in, so the anticheat falls back to boxes covering the range the entity could be in, and goes back to exact tracking once the entity settles. thats the lenient fallback from above, but it only kicks in when a player is lagging really badly, not during a normal fight

## Conclusion

the 26.3 queue is a lot more realistic once the step count is right, entities dont jump around as much when packets come in bursts. but for an anticheat it means you cant just track 2 positions anymore, you have to replay the client's queue for every order the packets could have arrived in

if your reach check uses the old lerp math on 26.3, or tracks the queue but gets the edge cases wrong, it will either false flag or let reach through. it might not be off by much most of the time, but small gaps in reach checks add up

thanks for reading
