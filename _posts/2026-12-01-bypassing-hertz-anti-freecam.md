---
layout: post
title: "Bypassing Hertz Anti-Freecam"
date: 2026-12-01 00:00:00 +0000
tags: [meta]
description: "Reversing the shader resource pack behind Hertz's \"Camera Guard\" and getting freecam working again."
---

## What is Hertz Anti-Freecam?

Hertz Anti-Freecam claims to be the fix for people using freecam in Minecraft. freecam is a client side visual cheat that moves the camera away from your player so you can fly the view around while your character stays still. they claim to flag freecam but is it really true?

### Quick notes

i will only be explaining how i defeated "Camera Guard", the other features inside Hertz Anti-Freecam use raytracing and other tricks to hide block entities and other blocks from the client

## Understanding how "Camera Guard" works

"Camera Guard" uses a resource pack with shaders, the plugin sends it to you when you join so the server will prompt you to download a resource pack

![Server wanting user to download resource pack on join]({{ "/assets/images/hertz-anti-freecam/hertz-freecam-resource-pack.png" | relative_url }})

deny the resource pack and the server kicks you out just like it would for any other required resource pack...

![resource pack disconnect]({{ "/assets/images/hertz-anti-freecam/resource-pack-disconnect.png" | relative_url }})

ok so what about a resource pack spoofer? its a feature you can find in a lot of cheat clients going into 2027

from my testing the one in [Neon](https://neonclient.com) actually bypasses this, it lets you join without accepting any resource pack and the plugin has no idea. so much for "anti-tamper" checks :/

but thats boring, lets reverse the resource pack and attack "Camera Guard" itself

## Understanding what the resource pack does

first we need the downloaded pack, the game stores server packs in `.minecraft/downloads` so we can just grab it from there

the file is named after its hash and has no extension but its just a normal .zip file. once its extracted you can see a lot of GLSL shader files, Mojang added core shader support to resource packs back in `1.17`

the shaders inside the pack are intentionally scrambled and "obfuscated"

![shader files]({{ "/assets/images/hertz-anti-freecam/hertz-pack-obfuscation-attempt.png" | relative_url }})

lets look at some of the files and see what we are dealing with...

![obf-1]({{ "/assets/images/hertz-anti-freecam/obf-1.png" | relative_url }})

![obf-2]({{ "/assets/images/hertz-anti-freecam/obf-2.png" | relative_url }})

![obf-3]({{ "/assets/images/hertz-anti-freecam/obf-3.png" | relative_url }})

the obfuscation isnt very deep, heres what they did:

- constant hiding, every number is written as a sum or XOR so `(0.984375 + 0.015625)` is just `1.0` and `(3148 ^ 3106)` is `110`. this is pretty common in Java obfuscators and most modern ones do a better job at it. i unfolded it with a quick tool i made
- 159 decoy functions that never get called
- random file, function and variable names, every shader file even gets its own copy of the code with different names
- anti-tamper, the settings are stored a second time in an encoded table and checked with a checksum, theres also duplicate versions of the same math that get checked against each other and a small self test

it feels like a poor attempt at hiding the logic but it has to run on the GPU for every vertex, so maybe they wanted to keep it lightweight? thats the only reason i could think of

## How the plugin configures the shader

i was also interested in how the plugin talks to the resource pack to configure it. they dont send you another pack so they had to be doing something, and once the code is partially deobfuscated you can see it. the server spawns in text displays and the shader reads its settings straight from them, this is a very cool approach in my opinion

here is the run down on how it works (they kept this cryptic in one of their tiktok videos)

a text display has a background colour which is a 32-bit ARGB value, the shader reads each of the 4 channels as a number from 0 to 255

| Channel | Value | Meaning |
|---------|-------|---------|
| Alpha   | 4-8   | Check mode: 4 = look strip, 5 = within 10 blocks, 6 = wide strip, 7 = no check (stall only), 8 = silent |
| Red     | 110   | Tag that says "this is a marker" |
| Green   | 0-255 | Extra tolerance in quarter blocks, widens the strip or the 10 block range, probably to allow for lag or movement |
| Blue    | bits  | Flags (below) |

the blue channel is a set of flags:

- bits 0-2 pick one of 8 bits from a secret key table
- bit 3 asks for a GPU stall when it doesnt match that key bit, so you cant tell which markers want a stall just from the packets
- bits 4-5 pick how long the stall is and bit 6 picks between two tables of loop counts (500,000 up to 6,000,000 iterations)
- bit 7 forces the marker to be processed even if your camera passes the check

the server places each display where your camera should see it, based on the position and rotation you send. the shader then checks where the display actually ends up compared to your real camera. with freecam your camera is somewhere else so the check fails and the marker gets turned into a black quad covering your whole screen

some values aren't set per marker, they are written into the shader itself:
- the marker red (110) and the alpha range
- the distances: 4 and 10 blocks, the 0.05 block thickness, the strip heights
- the stall loop counts and the key bit table
- the hash seeds used for the integrity check

the hash seeds change between pack builds, the copy in this post and an older download i had use different seeds but both decode to the exact same settings

## How the server detects it

they also claim to flag and ban you for freecam server side, so how does this work?

i debugged this on the server side using a packet debugger for pong packets and its very likely they use some analysis of this. when the camera check fails the shader can also run a huge pointless loop on the GPU which makes your FPS drop alot, this flags a check in game and in console. its not instant though, it takes some time to build up

they probably use the pong packet because the client handles it on the main thread, which is also the render thread. if you send a ping every tick you can tell when the clients rendering stalls. alot of anti-cheat plugins already use this to make sure the client is ticking and for confirming actions using a pre-post system

![in-game-pongs]({{ "/assets/images/hertz-anti-freecam/transactions.png" | relative_url }})

these packets get sent every tick from the server. some bad anti-cheats might have issues with this design since they also send out pings every tick, but if both plugins only track their own packets there shouldn't be any issues. the only cost is higher throughput on the network stack (not good for big playerbases, could cause netty thread lag)

when using freecam the shader puts a black screen over your camera view

![freecam-being-blocked]({{ "/assets/images/hertz-anti-freecam/normal-freecam-detected.png" | relative_url }})

and since our game is lagging the plugin is able to detect me using freecam, its stalling the render thread of the game

```
[02:06:14 WARN]: [HertzAntiFreecam] Camera Guard: WeakReference may be using a Freecam (still, ping 36 ms, signal for 6 s).
[02:06:27 WARN]: [HertzAntiFreecam] Camera Guard: WeakReference is using a Freecam, detected 2 times (still, ping 35 ms).
[02:06:33 WARN]: [HertzAntiFreecam] Camera Guard: WeakReference kicked (Freecam, 3/3).
[02:06:35 INFO]: WeakReference lost connection: ʜᴇʀᴛᴢᴀɴᴛɪꜰʀᴇᴇᴄᴀᴍ
                                        
ᴋɪᴄᴋᴇᴅ ꜰʀᴏᴍ ᴛʜᴇ sᴇʀᴠᴇʀ
The server recognised a camera detached from your character.
» Reason: Freecam
» Detections: 3/3
If you think this is a mistake, contact the staff.
[02:06:35 INFO]: WeakReference left the game
```

## The reconstructed shader

here is the shader reconstructed into a single file using Claude Opus 5.5

```glsl
#version 330
#extension GL_ARB_separate_shader_objects : require
#if !defined(IS_GUI) && !defined(IS_SEE_THROUGH)
#include <minecraft:fog.glsl>
#include <minecraft:sample_lightmap.glsl>
#endif
#include <minecraft:dynamictransforms.glsl>
#include <minecraft:projection.glsl>
layout(location = 0) in vec3 Position;
layout(location = 1) in vec4 Color;
layout(location = 2) in vec2 UV0;
#if !defined(IS_GUI) && !defined(IS_SEE_THROUGH)
layout(location = 3) in ivec2 UV2;
#endif
#if !defined(IS_GUI) && !defined(IS_SEE_THROUGH)
uniform sampler2D Sampler2;
layout(location = 0) out float sphericalVertexDistance;
layout(location = 1) out float cylindricalVertexDistance;
#endif
layout(location = 2) out vec4 vertexColor;
layout(location = 3) out vec2 texCoord0;
#ifndef IS_GUI
const ivec4 MARKER = ivec4(110, 0, 0, 4);

const int MODE_SLAB = 0;
const int MODE_SPHERE = 1;
const int MODE_WIDE_SLAB = 2;
const int MODE_UNCHECKED = 3;
const int MODE_PROBE = 4;

const float SPHERE_RADIUS = 10.0;
const float SLAB_THICKNESS = 0.05;
const float SLAB_LENGTH = 4.0;
const float SLAB_BELOW = 0.15;
const float SLAB_ABOVE = 0.6;
const float WIDE_SLAB_BELOW = 1.5;
const float WIDE_SLAB_ABOVE = 1.5;
const float MAX_DISTANCE_MISMATCH = 0.25;
const float MAX_TRANSFORM_ERROR = 0.01;

const bool DEBUG_COLORS = false;
const bool BLACKOUT_ENABLED = true;
const bool IGNORE_BLUE_MATCH = true;

const int BURN_ITERATIONS_A[4] = int[4](1000000, 3000000, 6000000, 500000);
const int BURN_ITERATIONS_B[4] = int[4](1000000, 2500000, 4000000, 500000);

const vec4 BLACKOUT_COLOR = vec4(0.0, 0.0, 0.0, 1.0);
const vec4 OFFSCREEN = vec4(2.0, 2.0, 2.0, 1.0);
const vec2 FULLSCREEN_CORNERS[4] = vec2[4](vec2(-1.0, -1.0), vec2(1.0, -1.0), vec2(1.0, 1.0), vec2(-1.0, 1.0));
const vec3 VIEW_FORWARD = vec3(0.0, 0.0, -1.0);

const uint SEED = 1934500254u;
const uint EXPECTED_CHECKSUM = 3948258952u;
const uint CHALLENGE_KEY = 3067257960u;
const uint MASKED_TABLE[16] = uint[16](2967011310u, 272357360u, 3081492361u, 3301579176u, 1397419771u, 1921529193u, 865980857u, 648780400u, 1101197501u, 4280385697u, 3043294524u, 3749923399u, 474568589u, 835350508u, 817304026u, 2112776073u);

const int TABLE_THICKNESS = 0;
const int TABLE_SPHERE_RADIUS = 1;
const int TABLE_LENGTH = 2;
const int TABLE_BELOW = 3;
const int TABLE_ABOVE = 4;
const int TABLE_WIDE_BELOW = 5;
const int TABLE_WIDE_ABOVE = 6;
const int TABLE_MARKER = 7;
const int TABLE_BURN_A = 8;
const int TABLE_BURN_B = 12;

vec3 viewUp() {
    return normalize(ModelViewMat[1].xyz);
}

float axisSegmentDistance(vec3 point, vec3 origin, vec3 axis, float minT, float maxT) {
    float t = clamp(dot(point - origin, axis), minT, maxT);
    return length(point - origin - axis * t);
}

float slabDistance(vec3 point, float depth, float minUp, float maxUp) {
    vec3 up = viewUp();
    float cosine = dot(VIEW_FORWARD, up);
    float sineSquared = 1.0 - cosine * cosine;
    if (sineSquared > 1e-4) {
        float alongForward = dot(point, VIEW_FORWARD);
        float alongUp = dot(point, up);
        float forwardCoord = (alongForward - cosine * alongUp) / sineSquared;
        float upCoord = (alongUp - cosine * alongForward) / sineSquared;
        if (forwardCoord >= 0.0 && forwardCoord <= depth && upCoord >= minUp && upCoord <= maxUp) {
            return length(point - VIEW_FORWARD * forwardCoord - up * upCoord);
        }
    }
    float edge = axisSegmentDistance(point, up * minUp, VIEW_FORWARD, 0.0, depth);
    edge = min(edge, axisSegmentDistance(point, up * maxUp, VIEW_FORWARD, 0.0, depth));
    edge = min(edge, axisSegmentDistance(point, vec3(0.0), up, minUp, maxUp));
    return min(edge, axisSegmentDistance(point, VIEW_FORWARD * depth, up, minUp, maxUp));
}

uint tableMask(uint index) {
    uint hash = SEED ^ (index * 2654435769u);
    hash ^= hash >> 16u;
    hash *= 2146121005u;
    hash ^= hash >> 15u;
    return hash;
}

uint tableEntry(int index) {
    return MASKED_TABLE[index] ^ tableMask(uint(index));
}

float tableFloat(int index) {
    return float(tableEntry(index)) / 4096.0;
}

uint checksumStep(uint hash, uint value) {
    uint mixed = (hash ^ value) * 16777619u;
    return mixed ^ (mixed >> 13u);
}

uint computeChecksum() {
    uint hash = SEED;
    hash = checksumStep(hash, uint(MARKER.r));
    hash = checksumStep(hash, uint(MARKER.b));
    hash = checksumStep(hash, uint(MARKER.a));
    for (int i = 0; i < 4; i++) {
        hash = checksumStep(hash, uint(BURN_ITERATIONS_A[i]));
        hash = checksumStep(hash, uint(BURN_ITERATIONS_B[i]));
    }
    hash = checksumStep(hash, BLACKOUT_ENABLED ? 1u : 0u);
    hash = checksumStep(hash, DEBUG_COLORS ? 1u : 0u);
    hash = checksumStep(hash, IGNORE_BLUE_MATCH ? 1u : 0u);
    hash = checksumStep(hash, CHALLENGE_KEY);
    for (int i = 0; i < 16; i++) {
        hash = checksumStep(hash, MASKED_TABLE[i]);
    }
    return hash;
}

bool constantsIntact() {
    bool intact = computeChecksum() == EXPECTED_CHECKSUM;
    intact = intact && abs(SLAB_THICKNESS - tableFloat(TABLE_THICKNESS)) < 0.001;
    intact = intact && abs(SPHERE_RADIUS - tableFloat(TABLE_SPHERE_RADIUS)) < 0.001;
    intact = intact && abs(SLAB_LENGTH - tableFloat(TABLE_LENGTH)) < 0.001;
    intact = intact && abs(SLAB_BELOW - tableFloat(TABLE_BELOW)) < 0.001;
    intact = intact && abs(SLAB_ABOVE - tableFloat(TABLE_ABOVE)) < 0.001;
    intact = intact && abs(WIDE_SLAB_BELOW - tableFloat(TABLE_WIDE_BELOW)) < 0.001;
    intact = intact && abs(WIDE_SLAB_ABOVE - tableFloat(TABLE_WIDE_ABOVE)) < 0.001;
    uint packedMarker = (uint(MARKER.r) << 16u) | (uint(MARKER.b) << 8u) | uint(MARKER.a);
    intact = intact && tableEntry(TABLE_MARKER) == packedMarker;
    for (int i = 0; i < 4; i++) {
        intact = intact && tableEntry(TABLE_BURN_A + i) == uint(BURN_ITERATIONS_A[i]);
        intact = intact && tableEntry(TABLE_BURN_B + i) == uint(BURN_ITERATIONS_B[i]);
    }
    return intact;
}

bool matchesTableMarker(ivec4 marker) {
    uint packedMarker = tableEntry(TABLE_MARKER);
    int mode = marker.a - int(packedMarker & 255u);
    return marker.r == int(packedMarker >> 16u) && (IGNORE_BLUE_MATCH || (marker.b & 7) == int((packedMarker >> 8u) & 255u))
            && mode >= 0 && mode <= MODE_PROBE;
}

float segmentDistance2D(vec2 point, vec2 start, vec2 end) {
    vec2 segment = end - start;
    float t = clamp(dot(point - start, segment) / max(dot(segment, segment), 1e-8), 0.0, 1.0);
    return distance(point, start + segment * t);
}

float segmentDistance3D(vec3 point, vec3 start, vec3 end) {
    vec3 segment = end - start;
    float t = clamp(dot(point - start, segment) / max(dot(segment, segment), 1e-8), 0.0, 1.0);
    return distance(point, start + segment * t);
}

float slabDistanceProjected(vec3 point, float depth, float minUp, float maxUp) {
    vec3 up = viewUp();
    float cosine = dot(up, VIEW_FORWARD);
    vec3 upPerpendicular = up - VIEW_FORWARD * cosine;
    float sine = length(upPerpendicular);
    if (sine > 0.01) {
        vec3 upPerpendicularDir = upPerpendicular / sine;
        vec2 planar = vec2(dot(point, VIEW_FORWARD), dot(point, upPerpendicularDir));
        float offPlane = length(point - VIEW_FORWARD * planar.x - upPerpendicularDir * planar.y);
        float upCoord = planar.y / sine;
        float forwardCoord = planar.x - cosine * upCoord;
        if (forwardCoord >= 0.0 && forwardCoord <= depth && upCoord >= minUp && upCoord <= maxUp) {
            return offPlane;
        }
        vec2 nearBottom = vec2(cosine * minUp, sine * minUp);
        vec2 nearTop = vec2(cosine * maxUp, sine * maxUp);
        vec2 depthOffset = vec2(depth, 0.0);
        float inPlane = min(min(segmentDistance2D(planar, nearBottom, nearTop), segmentDistance2D(planar, nearBottom + depthOffset, nearTop + depthOffset)),
                min(segmentDistance2D(planar, nearBottom, nearBottom + depthOffset), segmentDistance2D(planar, nearTop, nearTop + depthOffset)));
        return sqrt(offPlane * offPlane + inPlane * inPlane);
    }
    float edge = segmentDistance3D(point, up * minUp, up * minUp + VIEW_FORWARD * depth);
    edge = min(edge, segmentDistance3D(point, up * maxUp, up * maxUp + VIEW_FORWARD * depth));
    edge = min(edge, segmentDistance3D(point, up * minUp, up * maxUp));
    return min(edge, segmentDistance3D(point, up * minUp + VIEW_FORWARD * depth, up * maxUp + VIEW_FORWARD * depth));
}

vec3 manualViewPosition() {
    vec3 viewPosition = vec3(0.0);
    for (int row = 0; row < 3; row++) {
        viewPosition[row] = dot(vec4(ModelViewMat[0][row], ModelViewMat[1][row], ModelViewMat[2][row], ModelViewMat[3][row]),
                vec4(Position, 1.0));
    }
    return viewPosition;
}

bool challengeBit(uint lowBits) {
    uint hash = CHALLENGE_KEY ^ (lowBits * 2654435769u);
    hash ^= hash >> 16u;
    hash *= 2246822507u;
    hash ^= hash >> 13u;
    return (hash & 1u) == 1u;
}

float signedZoneDistance(vec3 point, ivec4 marker) {
    float slack = float(marker.g) * 0.25;
    int mode = marker.a - int(tableEntry(TABLE_MARKER) & 255u);
    if (mode == MODE_SPHERE) {
        return length(point) - (tableFloat(TABLE_SPHERE_RADIUS) + slack);
    }
    float depth = tableFloat(TABLE_LENGTH);
    float scale = 1.0 + slack / depth;
    bool wide = mode == MODE_WIDE_SLAB;
    float minUp = -(wide ? tableFloat(TABLE_WIDE_BELOW) : tableFloat(TABLE_BELOW)) * scale;
    float maxUp = (wide ? tableFloat(TABLE_WIDE_ABOVE) : tableFloat(TABLE_ABOVE)) * scale;
    return (slabDistanceProjected(point, depth * scale, minUp, maxUp) - tableFloat(TABLE_THICKNESS) * scale) / scale;
}

bool outsideZone(vec3 point, ivec4 marker) {
    float slack = float(marker.g) * 0.25;
    if (marker.a == MARKER.a + MODE_SPHERE) {
        return length(point) > SPHERE_RADIUS + slack;
    }
    float scale = 1.0 + slack / SLAB_LENGTH;
    bool wide = marker.a == MARKER.a + MODE_WIDE_SLAB;
    float minUp = -(wide ? WIDE_SLAB_BELOW : SLAB_BELOW) * scale;
    float maxUp = (wide ? WIDE_SLAB_ABOVE : SLAB_ABOVE) * scale;
    return slabDistance(point, SLAB_LENGTH * scale, minUp, maxUp) > SLAB_THICKNESS * scale;
}

bool matchesMarker(ivec4 marker) {
    return marker.r == MARKER.r && (IGNORE_BLUE_MATCH || (marker.b & 7) == MARKER.b)
            && marker.a >= MARKER.a + MODE_SLAB && marker.a <= MARKER.a + MODE_PROBE;
}

bool selfTestPasses(ivec4 marker) {
    uint packedMarker = tableEntry(TABLE_MARKER);
    ivec4 tableMarker = ivec4(int(packedMarker >> 16u), 0, int((packedMarker >> 8u) & 255u), int(packedMarker & 255u));

    bool passes = !matchesMarker(tableMarker + ivec4(0, 0, 0, MODE_PROBE + 1)) && !matchesMarker(tableMarker - ivec4(0, 0, 0, 1));
    for (int mode = MODE_SLAB; mode <= MODE_PROBE; mode++) {
        passes = passes && matchesMarker(tableMarker + ivec4(0, 0, 0, mode));
    }

    ivec4 slabMarker = ivec4(marker.rgb, tableMarker.a);
    float scale = 1.0 + float(marker.g) * 0.25 / tableFloat(TABLE_LENGTH);
    vec3 up = viewUp();
    vec3 side = cross(VIEW_FORWARD, up);
    side = dot(side, side) > 1e-4 ? normalize(side) : vec3(1.0, 0.0, 0.0);
    vec3 insidePoint = VIEW_FORWARD + up * (0.2 * scale);
    float sideOffset = 2.0 * tableFloat(TABLE_THICKNESS) * scale + 1.0;
    vec3 besidePoint = insidePoint + side * sideOffset;
    vec3 beyondPoint = VIEW_FORWARD * (tableFloat(TABLE_LENGTH) * scale + sideOffset) + up * (0.2 * scale);
    return passes && !outsideZone(insidePoint, slabMarker) && outsideZone(besidePoint, slabMarker) && outsideZone(beyondPoint, slabMarker);
}

float finishBurn(float value, int iterations) {
    uint hash = uint(value * 16777216.0) ^ SEED;
    for (int i = 0; i < iterations; i++) {
        hash ^= hash >> 15u;
        hash *= 739982445u;
        hash ^= hash >> 12u;
        hash *= 695872825u;
        hash ^= hash >> 15u;
        hash *= 2221713035u;
        hash += uint(i);
    }
    return 0.5 + 0.25 * float(hash >> 9u) / 8388608.0;
}

float burn(ivec4 marker, vec3 position, bool enabled, bool finishShortfall) {
    float value = 0.5 + 0.25 * fract(dot(position, vec3(0.06711056, 0.00583715, 0.0312)));
    bool keyBit = IGNORE_BLUE_MATCH && challengeBit(uint(marker.b & 7));
    bool armed = ((marker.b & 8) != 0) != keyBit;
    if (armed && enabled) {
        int tier = (marker.b >> 4) & 3;
        bool useTableB = (marker.b & 64) != 0;
        int tableIterations = int(tableEntry((useTableB ? TABLE_BURN_B : TABLE_BURN_A) + tier));
        int iterations = max(useTableB ? BURN_ITERATIONS_B[tier] : BURN_ITERATIONS_A[tier], tableIterations);
        int completed = 0;
        for (int i = iterations; i > 0; i--) {
            value = fract(sin(value * 17.173 + float(iterations - i) * 0.13) * 43758.547);
            completed++;
        }
        if (finishShortfall && completed < tableIterations) {
            value = finishBurn(value, tableIterations - completed);
        }
    }
    return value;
}

vec4 fullscreenVertex(int vertexIndex) {
    vec4 nearPlane = ProjMat * vec4(0.0, 0.0, -0.1, 1.0);
    return vec4(FULLSCREEN_CORNERS[vertexIndex % 4], nearPlane.z / nearPlane.w, 1.0);
}
#endif
void main() {
#ifndef IS_GUI
    ivec4 marker = ivec4(round(255.0 * Color));

    bool isMarker = matchesMarker(marker);
    bool isTableMarker = matchesTableMarker(marker);
    if (isMarker || isTableMarker) {
        vec3 viewPosition = (ModelViewMat * vec4(Position, 1.0)).xyz;
        vec3 checkViewPosition = manualViewPosition();
        bool unchecked = marker.a == MARKER.a + MODE_UNCHECKED;
        bool outside = !unchecked && outsideZone(viewPosition, marker);
        float tableDistance = unchecked ? 0.0 : signedZoneDistance(checkViewPosition, marker);
        bool cameraMoved = outside || tableDistance > 0.0;
        bool tampered = isMarker != isTableMarker || !constantsIntact() || !selfTestPasses(marker)
                || outside && tableDistance < -MAX_DISTANCE_MISMATCH || !outside && tableDistance > MAX_DISTANCE_MISMATCH
                || distance(viewPosition, checkViewPosition) > MAX_TRANSFORM_ERROR * (1.0 + length(checkViewPosition));
        bool slabMode = marker.a == MARKER.a + MODE_SLAB || marker.a == MARKER.a + MODE_WIDE_SLAB;
#ifndef IS_SEE_THROUGH
        sphericalVertexDistance = 0.0;
        cylindricalVertexDistance = 0.0;
#endif
        texCoord0 = UV0;
        if (cameraMoved || (marker.b & 128) != 0) {
            bool burnEnabled = !(tampered && slabMode && !cameraMoved);
            bool finishShortfall = !(slabMode && !cameraMoved);
            bool shouldBlackout = cameraMoved && marker.a != MARKER.a + MODE_PROBE && (BLACKOUT_ENABLED || DEBUG_COLORS);
            bool blackout = (burn(marker, Position, burnEnabled, finishShortfall) == 0.25) != shouldBlackout;
            gl_Position = blackout ? fullscreenVertex(gl_VertexIndex) : OFFSCREEN;
            vertexColor = !DEBUG_COLORS ? BLACKOUT_COLOR
                    : marker.a == MARKER.a + MODE_SPHERE ? vec4(0.0, 0.0, 0.6, 1.0) : vec4(0.6, 0.0, 0.0, 1.0);
        } else {
            gl_Position = OFFSCREEN;
            vertexColor = vec4(0.0);
        }
        return;
    }
#endif
    gl_Position = ProjMat * ModelViewMat * vec4(Position, 1.0);
#if !defined(IS_GUI) && !defined(IS_SEE_THROUGH)
    sphericalVertexDistance = fog_spherical_distance(Position);
    cylindricalVertexDistance = fog_cylindrical_distance(Position);
    vertexColor = Color * sample_lightmap(Sampler2, UV2);
#else
    vertexColor = Color;
#endif
    texCoord0 = UV0;
}
```

one funny thing in here is the `burn(...) == 0.25` check, it will basically never be true. without the loop `burn` gives back something between 0.5 and 0.75 and the loop would have to land on exactly 0.25. its only there so the GPU driver doesnt optimise the loop away as dead code, that loop is the stall the server is measuring

## How to defeat this system

there are 2 ways you can bypass this system

### Method 1: cancel pong packets

we can simply cancel all pong packets on the client, but this will mess with modern anti-cheats too since they need this packet in most cases (like Grim). this only stops us from flagging the check and getting kicked / banned, the black screen is still there

![method-1]({{ "/assets/images/hertz-anti-freecam/method-1.png" | relative_url }})

### Method 2: filter out the shader

we can hook `ShaderManager#loadConfigs` and filter the anti-freecam shaders out of the `ResourceManager#listResources` call. the shader never loads so nothing lags and the check has nothing to measure, therefore bypassing the check entirely

the pack only overrides these 4 shader paths

```
shaders/core/text.vsh
shaders/core/rendertype_text_background.vsh
shaders/core/rendertype_text_background_see_through.vsh
shaders/core/text_background.vsh
```

we can put these into a set and call it `TEXT_VERTEX_SHADERS`

```java
private static final Set<String> TEXT_VERTEX_SHADERS = Set.of(
    "shaders/core/text.vsh",
    "shaders/core/rendertype_text_background.vsh",
    "shaders/core/rendertype_text_background_see_through.vsh",
    "shaders/core/text_background.vsh"
);
```

once we have these setup its quite straight forward to bypass the anti-freecam system, we need to create a mixin

```java
@Mixin(ShaderManager.class)
public class ShaderManagerMixin {
    @WrapOperation(method = "loadConfigs", at = @At(value = "INVOKE", target = "Lnet/minecraft/server/packs/resources/ResourceManager;listResources(Ljava/lang/String;Lnet/minecraft/server/packs/resources/ResourceManager$Selector;)Ljava/util/Map;"))
    private static Map<Identifier, Resource> filterAntiFreecamShaders(
        ResourceManager resourceManager,
        String path,
        ResourceManager.Selector selector,
        Operation<Map<Identifier, Resource>> original
    ) {
        return FreeCameraFeature.filterAntiFreecamShaders(
            resourceManager,
            original.call(resourceManager, path, selector)
        );
    }
}
```

then in our freecam module we can create a filter that swaps each matching shader for the next one down the resource stack (usually the vanilla one) or removes it if there isnt one

```java
public static Map<Identifier, Resource> filterAntiFreecamShaders(
    ResourceManager resourceManager,
    Map<Identifier, Resource> resources
) {
    boolean bypassEnabled = instance != null && instance.toggled()
        && instance.shaderBypass.get();
    boolean detected = false;
    Map<Identifier, Resource> filtered = null;

    for (Map.Entry<Identifier, Resource> entry : resources.entrySet()) {
        Identifier id = entry.getKey();
        if (!isAntiFreecamShader(id, entry.getValue())) {
            continue;
        }

        detected = true;
        if (!bypassEnabled) {
            break;
        }

        if (filtered == null) {
            filtered = new HashMap<>(resources);
        }

        Resource fallback = findFallback(resourceManager, id);
        if (fallback != null) {
            filtered.put(id, fallback);
        } else {
            filtered.remove(id);
        }
    }

    antiFreecamShaderDetected = detected;
    shaderBypassActive = filtered != null;
    return filtered != null ? filtered : resources;
}

private static Resource findFallback(ResourceManager resourceManager, Identifier id) {
    for (Resource candidate : resourceManager.getResourceStack(id)) {
        if (!isAntiFreecamShader(id, candidate)) {
            return candidate;
        }
    }
    return null;
}

private static boolean isAntiFreecamShader(Identifier id, Resource resource) {
    if (!id.getNamespace().equals("minecraft") || !TEXT_VERTEX_SHADERS.contains(id.getPath())) {
        return false;
    }

    if (resource.source().location().source() == PackSource.SERVER) {
        return true;
    }

    try {
        String source = resource.readAllAsString();
        return source.contains("ModelViewMat")
            && (source.contains("gl_VertexIndex") || source.contains("gl_VertexID"))
            && source.contains("^");
    } catch (IOException ignored) {
        return false;
    }
}
```

now thats all good right? it does bypass the shader but only when shaders get loaded which happens on join, so when the module gets enabled we need to force the client to reload its shaders silently

```java
private static void reloadShaders() {
    MC.execute(() -> shaderReloadFuture = shaderReloadFuture
        .handle((_, _) -> null)
        .thenCompose(
            _ -> MC.getShaderManager()
                .reload(
                    new PreparableReloadListener.SharedState(MC.getResourceManager()),
                    Util.backgroundExecutor(),
                    IMMEDIATE_BARRIER,
                    MC
                )
        ));
}
```

once enabled we have a full work around on demand for the shader thats applied

![full-bypass]({{ "/assets/images/hertz-anti-freecam/full-bypass.png" | relative_url }})

there are no kicks or detections as the game isn't lagging and the GPU / render thread isn't stalling so they cant flag this

me and a friend spent a good hour trying to get a false flag using fake lag and low fps but it seems stable so thats good, it will for sure stop the idiots who dont understand how the game works

but there is something wrong with the shader applied, i noticed very bad FPS drops and GPU stalls randomly. on any other server i didnt get these issues, only when this plugin applied the resource pack. the shader actually explains it, bit 7 in the blue channel forces a marker to run the stall even when your camera is fine. my guess is the server sends these to check the pack is still loaded, which means every legit player pays for it with lag

## Conclusion

the result you end up with is a full bypass for Hertz Anti-Freecam "Camera Guard"

freecam is a client side visual cheat and you cant fully block it, but you can try by applying a shader like the one shown here. this plugin is unique, i have been in the anti-cheat and cheating community for over 11 years now and i haven't seen anyone else do this. i did make a video on this bypass [https://www.youtube.com/watch?v=uMv5DLst4GQ](https://www.youtube.com/watch?v=uMv5DLst4GQ)

they claimed i changed the config this was done entirely on the default config. in response i made this breakdown on how i defeated the system. they will likely make some stupid reason up again about this, they can try this method themselves and see how flawed their plugin is

thank you for reading my short post about this plugin, i will probably make other breakdowns on other stuff in the future
