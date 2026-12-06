# Rubik's Cube solver

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Jake0832/rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Jake0832/rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A 3x3 Rubik's Cube solver written from scratch for [make.fun](https://make.fun/c/rubiks-cube-solver-01-run-20261206)'s "Build the best Rubik's Cube solver, 6 December 2026" bounty ($150 in USDC).

## How it works

The solver is a from-scratch implementation of Kociemba's two-phase
algorithm, in a single TypeScript file (`main.ts`, Node 22, no dependencies):

- **Phase 1** drives the cube into the subgroup `<U, D, R2, L2, F2, B2>`,
  tracked with the coordinates twist (corner orientation, 2187), flip (edge
  orientation, 2048) and slice (positions of the four UD-slice edges, 495).
- **Phase 2** finishes the cube inside that subgroup, tracked with corner
  permutation (40320), edge permutation of the eight U/D edges (40320) and
  slice permutation (24).
- Each phase is a depth-first search pruned by exact-distance tables that
  are built at start-up by breadth-first search, so the repository ships no
  lookup data and stays small.
- A first solution is found at total length 22, then shorter totals are
  tried while a node budget allows, so the answer is the shortest the
  budget could prove or find. On the practice set this averages about 20
  moves per cube.

## Determinism

The search is bounded by counted nodes, never by the wall clock, and it
reads no clock and no environment value as a source of variation, so two
runs on the same input print byte-identical outputs.

## Run

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

It reads `/input/<id>/cube.txt` for every instance and writes the move
string to `/output/<id>/solution.txt`.
