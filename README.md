# The Last of Us Inspired Rope System

[![The Last of Us Inspired Rope System](docs/thumbnail.png)](https://berkyesildurak.com/experiments/last-of-us-rope-system)

A third-person cable puzzle with a simulated rope you carry, coil and throw.

Inspired by the rope and cable puzzles of The Last of Us Part II. Pick up a generator cable, wind it into a coil hand over hand, throw it over a fence, walk round through the gate and plug it into the power panel. The cable is too short to go round, so it has to go over. Runs on phones too.

**Demo:** [Live demo scenes](https://berkyesildurak.com/experiments/last-of-us-rope-system)

**Reference:** [The Last of Us Part II rope gameplay](https://www.youtube.com/watch?v=RfZ1y7Y-2N4)

## Technical notes

**Libraries:** three.js 0.169, esbuild (single-file build). Props modelled in Blender, exported as meshopt-compressed glTF.

**Techniques**
- The cable is a 141-particle XPBD rope (small steps, 14 substeps per frame) with long-range tethers, one-sided bending, segment-to-segment self collision and Coulomb friction. The coil in the hand is the rope itself, its loops pinned in the fist, so it swings and collides like the rest.
- Hands hold the rope at points that slide along it, never by snapping a particle into the fist, so winding in, paying out and passing cable through the hands stay smooth.
- The end of the cable is decided by geometry, the rope's length against the shortest path round the corners it touches, and the body is held back by a spring with the character's mass behind it.
- The rope collides with the level's boxes, with fences it may only cross over the top, and with the character's body as capsules on its bones.
- The character's Mixamo clips are layered with procedural arms (two-bone IK and a power grip on the rope), a stoop to pick up and a throw.
