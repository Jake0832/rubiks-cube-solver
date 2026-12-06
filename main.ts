// Rubik's Cube solver: my own from-scratch Kociemba two-phase solver.
//
// The program reads every cube in /input/<id>/cube.txt (54 facelets, Kociemba
// order U,R,F,D,L,B) and writes a move string to /output/<id>/solution.txt.
// It is fully deterministic: the search is bounded by counted nodes, never by
// the wall clock, and it reads no clock and no environment value as a source
// of variation. All pruning tables are built at start-up by breadth-first
// search, so the repository ships no lookup data.
//
// Phase 1 drives a cube into the subgroup <U,D,R2,L2,F2,B2>, tracked with the
// three coordinates twist (corner orientation, 2187), flip (edge orientation,
// 2048) and slice (positions of the four UD-slice edges, 495). Phase 2 then
// finishes the cube inside that subgroup with the coordinates corner
// permutation (40320), edge permutation of the eight U/D edges (40320) and
// slice permutation (24). Each phase is an iterative-deepening depth-first
// search pruned by breadth-first tables; the first solution found is then
// improved by re-searching for shorter total lengths under a node budget.
//
// Move numbering: move m = face * 3 + power, faces in the order U,R,F,D,L,B,
// power 0 a quarter turn, 1 a half turn, 2 a counter-clockwise quarter turn.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const FACES = 'URFDLB';

// ---------------------------------------------------------------------------
// The six face turns, as cubie permutations and orientation changes.
// cp[to] is the corner that moves into position `to`, co[to] the twist added
// there; ep/eo likewise for the twelve edges. These six tables *define* the
// puzzle's moves (the same definition the kit's cube model uses).
// Corners: 0 URF, 1 UFL, 2 ULB, 3 UBR, 4 DFR, 5 DLF, 6 DBL, 7 DRB.
// Edges:   0 UR, 1 UF, 2 UL, 3 UB, 4 DR, 5 DF, 6 DL, 7 DB, 8 FR, 9 FL, 10 BL, 11 BR.
const BASIC_CP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const BASIC_CO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0], // U
  [2, 0, 0, 1, 1, 0, 0, 2], // R
  [1, 2, 0, 0, 2, 1, 0, 0], // F
  [0, 0, 0, 0, 0, 0, 0, 0], // D
  [0, 1, 2, 0, 0, 2, 1, 0], // L
  [0, 0, 1, 2, 0, 0, 2, 1], // B
];
const BASIC_EP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B
];
const BASIC_EO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // U
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // R
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0], // F
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // D
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // L
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1], // B
];

// The 18 moves as cubie transforms: MOVES[m] is the face turn applied
// (power + 1) times, so that applying a move to a cube is one multiply.
type CubieMove = { cp: number[]; co: number[]; ep: number[]; eo: number[] };
const IDENTITY_MOVE: CubieMove = {
  cp: [0, 1, 2, 3, 4, 5, 6, 7],
  co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
};

function multiplyMove(a: CubieMove, b: CubieMove): CubieMove {
  // The cube you get by applying a and then b: (a*b).cp[to] = a.cp[b.cp[to]].
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let to = 0; to < 8; to++) {
    cp[to] = a.cp[b.cp[to]];
    co[to] = (a.co[b.cp[to]] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    ep[to] = a.ep[b.ep[to]];
    eo[to] = (a.eo[b.ep[to]] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

const MOVES: CubieMove[] = [];
for (let face = 0; face < 6; face++) {
  const turn: CubieMove = {
    cp: BASIC_CP[face].slice(),
    co: BASIC_CO[face].slice(),
    ep: BASIC_EP[face].slice(),
    eo: BASIC_EO[face].slice(),
  };
  let acc: CubieMove = IDENTITY_MOVE;
  for (let power = 0; power < 3; power++) {
    acc = multiplyMove(acc, turn);
    MOVES.push(acc);
  }
}

// The name of move m, e.g. 0 -> "U", 1 -> "U2", 2 -> "U'".
export function moveName(m: number): string {
  return FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
}

// ---------------------------------------------------------------------------
// Small combinatorics helpers.
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array<number>(13).fill(0));
  for (let k = 0; k <= n; k++) {
    CNK[n][k] = k === 0 || k === n ? 1 : CNK[n - 1][k - 1] + CNK[n - 1][k];
  }
}

// ---------------------------------------------------------------------------
// Coordinates. A cube is kept as cp[8], co[8], ep[12], eo[12].
export type CubeState = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

export function solvedCube(): CubeState {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

// Applies move m to the cube in place.
export function applyMove(c: CubeState, m: number): void {
  const mv = MOVES[m];
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let to = 0; to < 8; to++) {
    cp[to] = c.cp[mv.cp[to]];
    co[to] = (c.co[mv.cp[to]] + mv.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    ep[to] = c.ep[mv.ep[to]];
    eo[to] = (c.eo[mv.ep[to]] + mv.eo[to]) % 2;
  }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}

export function isSolved(c: CubeState): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// --- twist: corner orientation, 0..2186 (base-3 number of co[0..6]) ---
export function twistOf(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
export function twistToCo(t: number, co: number[]): void {
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = t % 3;
    sum += co[i];
    t = (t / 3) | 0;
  }
  co[7] = (3 - (sum % 3)) % 3;
}

// --- flip: edge orientation, 0..2047 (base-2 number of eo[0..10]) ---
export function flipOf(eo: number[]): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
export function flipToEo(f: number, eo: number[]): void {
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = f & 1;
    sum += eo[i];
    f >>= 1;
  }
  eo[11] = sum % 2;
}

// --- slice: positions of the four UD-slice edges (FR, FL, BL, BR = edges
// 8..11) among the twelve slots, as a colex combination index 0..494.
// The solved cube has the slice edges in slots 8,9,10,11, which is index 494.
export const SLICE_GOAL = 494;
export function sliceOf(ep: number[]): number {
  let idx = 0;
  let k = 0;
  for (let i = 0; i < 12; i++) {
    if (ep[i] >= 8) {
      idx += CNK[i][k + 1];
      k++;
    }
  }
  return idx;
}
export function sliceToEp(s: number, ep: number[]): void {
  // Unrank the combination: the four slot positions of the slice edges.
  const pos = [0, 0, 0, 0];
  let rem = s;
  for (let k = 3; k >= 0; k--) {
    let p = k;
    while (CNK[p + 1][k + 1] <= rem) p++;
    pos[k] = p;
    rem -= CNK[p][k + 1];
  }
  // Representative: slice edges in order at those slots, the other eight
  // edges in order at the remaining slots.
  let next = 0;
  let si = 0;
  for (let i = 0; i < 12; i++) {
    if (si < 4 && pos[si] === i) {
      ep[i] = 8 + si;
      si++;
    } else {
      ep[i] = next;
      next++;
    }
  }
}

// --- corner permutation, 0..40319 (Lehmer code of cp) ---
export function cpOf(cp: number[]): number {
  let code = 0;
  for (let i = 0; i < 8; i++) {
    let c = 0;
    for (let j = i + 1; j < 8; j++) if (cp[j] < cp[i]) c++;
    code += c * FACT[7 - i];
  }
  return code;
}
export function cpFromCode(code: number, cp: number[]): void {
  const avail = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let i = 0; i < 8; i++) {
    const f = FACT[7 - i];
    const q = (code / f) | 0;
    code -= q * f;
    cp[i] = avail[q];
    avail.splice(q, 1);
  }
}

// --- edge permutation of the eight U/D edges, 0..40319 (Lehmer code) ---
export function epOf8(ep: number[]): number {
  let code = 0;
  for (let i = 0; i < 8; i++) {
    let c = 0;
    for (let j = i + 1; j < 8; j++) if (ep[j] < ep[i]) c++;
    code += c * FACT[7 - i];
  }
  return code;
}
export function epFromCode8(code: number, ep: number[]): void {
  const avail = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let i = 0; i < 8; i++) {
    const f = FACT[7 - i];
    const q = (code / f) | 0;
    code -= q * f;
    ep[i] = avail[q];
    avail.splice(q, 1);
  }
}

// --- slice permutation, 0..23 (Lehmer code of the four slice edges) ---
export function spOf(ep: number[]): number {
  let code = 0;
  for (let i = 0; i < 4; i++) {
    let c = 0;
    for (let j = i + 1; j < 4; j++) if (ep[8 + j] < ep[8 + i]) c++;
    code += c * FACT[3 - i];
  }
  return code;
}
export function spFromCode(code: number, sp: number[]): void {
  const avail = [8, 9, 10, 11];
  for (let i = 0; i < 4; i++) {
    const f = FACT[3 - i];
    const q = (code / f) | 0;
    code -= q * f;
    sp[i] = avail[q];
    avail.splice(q, 1);
  }
}

// ---------------------------------------------------------------------------
// Facelets. A facelet index is 9 * face + position - 1, faces U,R,F,D,L,B.
// For corner position i the three facelets are listed U/D facelet first;
// for edge position i the two facelets in the order of the edge's colours.
const CORNER_FACELET: number[][] = [
  [8, 9, 20], // URF: U9 R1 F3
  [6, 18, 38], // UFL: U7 F1 L3
  [0, 36, 47], // ULB: U1 L1 B3
  [2, 45, 11], // UBR: U3 B1 R3
  [29, 26, 15], // DFR: D3 F9 R7
  [27, 44, 24], // DLF: D1 L9 F7
  [33, 53, 42], // DBL: D7 B9 L7
  [35, 17, 51], // DRB: D9 R9 B7
];
const EDGE_FACELET: number[][] = [
  [5, 10], // UR: U6 R2
  [7, 19], // UF: U8 F2
  [3, 37], // UL: U4 L2
  [1, 46], // UB: U2 B2
  [32, 16], // DR: D6 R8
  [28, 25], // DF: D2 F8
  [30, 43], // DL: D4 L8
  [34, 52], // DB: D8 B8
  [23, 12], // FR: F6 R4
  [21, 41], // FL: F4 L6
  [50, 39], // BL: B6 L4
  [48, 14], // BR: B4 R6
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The cube a 54-letter facelet string names, or null when it names none.
export function parseFacelets(s: string): CubeState | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

// The facelet string of a cube (used to check a parse round-trips).
export function toFacelets(c: CubeState): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) {
      out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) {
      out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
    }
  }
  return out.join('');
}

// ---------------------------------------------------------------------------
// Move tables: how each coordinate changes under each move.
// twistMove / flipMove / sliceMove cover all 18 moves; cpMove / epMove /
// spMove cover only the ten phase-2 moves (U,D in any power; R2,L2,F2,B2).
export const TWIST_N = 2187;
export const FLIP_N = 2048;
export const SLICE_N = 495;
export const CP_N = 40320;
export const EP_N = 40320;
export const SP_N = 24;
// The ten phase-2 moves, as move numbers, in a fixed order.
export const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const P2_FACE = [0, 0, 0, 3, 3, 3, 1, 4, 2, 5];

export let twistMove: Uint16Array;
export let flipMove: Uint16Array;
export let sliceMove: Uint16Array;
export let cpMove: Uint16Array;
export let epMove: Uint16Array;
export let spMove: Uint16Array;

function buildMoveTables(): void {
  twistMove = new Uint16Array(TWIST_N * 18);
  flipMove = new Uint16Array(FLIP_N * 18);
  sliceMove = new Uint16Array(SLICE_N * 18);
  cpMove = new Uint16Array(CP_N * 10);
  epMove = new Uint16Array(EP_N * 10);
  spMove = new Uint16Array(SP_N * 10);

  // Twist: a move changes corner orientation from corner orientation alone.
  const co = new Array<number>(8);
  const co2 = new Array<number>(8);
  for (let t = 0; t < TWIST_N; t++) {
    twistToCo(t, co);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      for (let to = 0; to < 8; to++) co2[to] = (co[mv.cp[to]] + mv.co[to]) % 3;
      twistMove[t * 18 + m] = twistOf(co2);
    }
  }
  // Flip: a move changes edge orientation from edge orientation alone.
  const eo = new Array<number>(12);
  const eo2 = new Array<number>(12);
  for (let f = 0; f < FLIP_N; f++) {
    flipToEo(f, eo);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      for (let to = 0; to < 12; to++) eo2[to] = (eo[mv.ep[to]] + mv.eo[to]) % 2;
      flipMove[f * 18 + m] = flipOf(eo2);
    }
  }
  // Slice: a move changes the slice-edge positions from those positions alone.
  const ep = new Array<number>(12);
  const ep2 = new Array<number>(12);
  for (let s = 0; s < SLICE_N; s++) {
    sliceToEp(s, ep);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      for (let to = 0; to < 12; to++) ep2[to] = ep[mv.ep[to]];
      sliceMove[s * 18 + m] = sliceOf(ep2);
    }
  }
  // Corner permutation under the ten phase-2 moves.
  const cp = new Array<number>(8);
  const cp2 = new Array<number>(8);
  for (let c = 0; c < CP_N; c++) {
    cpFromCode(c, cp);
    for (let pm = 0; pm < 10; pm++) {
      const mv = MOVES[P2_MOVES[pm]];
      for (let to = 0; to < 8; to++) cp2[to] = cp[mv.cp[to]];
      cpMove[c * 10 + pm] = cpOf(cp2);
    }
  }
  // Edge permutation of the eight U/D edges under the ten phase-2 moves.
  // A phase-2 move never moves a U/D edge into a slice slot, so the eight
  // values stay a permutation of 0..7.
  const ep8 = new Array<number>(8);
  const ep8b = new Array<number>(8);
  for (let e = 0; e < EP_N; e++) {
    epFromCode8(e, ep8);
    for (let pm = 0; pm < 10; pm++) {
      const mv = MOVES[P2_MOVES[pm]];
      for (let to = 0; to < 8; to++) ep8b[to] = ep8[mv.ep[to]];
      epMove[e * 10 + pm] = epOf8(ep8b);
    }
  }
  // Slice permutation under the ten phase-2 moves.
  const sp = new Array<number>(4);
  const sp2 = new Array<number>(4);
  for (let s = 0; s < SP_N; s++) {
    spFromCode(s, sp);
    for (let pm = 0; pm < 10; pm++) {
      const mv = MOVES[P2_MOVES[pm]];
      for (let to = 0; to < 4; to++) sp2[to] = sp[mv.ep[8 + to] - 8];
      // Encode the four slice-edge values back to 0..23.
      let code = 0;
      for (let i = 0; i < 4; i++) {
        let c = 0;
        for (let j = i + 1; j < 4; j++) if (sp2[j] < sp2[i]) c++;
        code += c * FACT[3 - i];
      }
      spMove[s * 10 + pm] = code;
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables: exact distances in a coordinate pair's space, built by
// breadth-first search from the solved pair. A table entry is the smallest
// number of moves that can bring that pair to its goal, so it is a lower
// bound on the moves still needed, and the search takes the maximum over
// the tables it has.
export let sliceFlipPrun: Uint8Array;
export let sliceTwistPrun: Uint8Array;
export let twistFlipPrun: Uint8Array;
export let sliceCornerPrun: Uint8Array;
export let sliceEdgePrun: Uint8Array;

// Breadth-first search over pairs (a, b): a moves by moveA, b by moveB.
// The state index is a * nB + b; the search starts at (startA, startB).
function bfsPair(
  nA: number,
  nB: number,
  moveA: Uint16Array,
  moveB: Uint16Array,
  startA: number,
  startB: number,
  nMoves: number,
): Uint8Array {
  const n = nA * nB;
  const prun = new Uint8Array(n);
  prun.fill(255);
  const queue = new Int32Array(n);
  let qh = 0;
  let qt = 0;
  const start = startA * nB + startB;
  prun[start] = 0;
  queue[qt++] = start;
  let depth = 0;
  while (qh < qt) {
    const levelEnd = qt;
    depth++;
    for (; qh < levelEnd; qh++) {
      const s = queue[qh];
      const a = (s / nB) | 0;
      const b = s - a * nB;
      const ra = a * nMoves;
      const rb = b * nMoves;
      for (let m = 0; m < nMoves; m++) {
        const ns = moveA[ra + m] * nB + moveB[rb + m];
        if (prun[ns] === 255) {
          prun[ns] = depth;
          queue[qt++] = ns;
        }
      }
    }
  }
  return prun;
}

export function initTables(): void {
  buildMoveTables();
  sliceFlipPrun = bfsPair(SLICE_N, FLIP_N, sliceMove, flipMove, SLICE_GOAL, 0, 18);
  sliceTwistPrun = bfsPair(SLICE_N, TWIST_N, sliceMove, twistMove, SLICE_GOAL, 0, 18);
  twistFlipPrun = bfsPair(TWIST_N, FLIP_N, twistMove, flipMove, 0, 0, 18);
  // Phase 2: the slice coordinate is fixed at its goal there, so the tables
  // pair the slice *permutation* with each permutation coordinate.
  sliceCornerPrun = bfsPair(SP_N, CP_N, spMove, cpMove, 0, 0, 10);
  sliceEdgePrun = bfsPair(SP_N, EP_N, spMove, epMove, 0, 0, 10);
}

// The largest distance in a pruning table (a check that the tables are sane).
export function prunMax(prun: Uint8Array): number {
  let mx = 0;
  for (let i = 0; i < prun.length; i++) if (prun[i] > mx && prun[i] < 255) mx = prun[i];
  return mx;
}

// ---------------------------------------------------------------------------
// Search.
//
// The work is bounded by counted nodes, never by the wall clock, so two runs
// on the same input always take the same path and print the same bytes.
// Every search below is a depth-first search with iterative-deepening
// flavour: phase 1 walks the (twist, flip, slice) coordinates down to a
// state in the subgroup, and at every such state phase 2 finishes the cube
// inside the subgroup. A first solution is found at total length 22 (or, if
// that fails, 24), then shorter totals are tried while the node budget
// allows, so the answer is the shortest the budget could prove or find.

// Phase 1 never needs more than twelve moves: the (twist, flip, slice)
// space has diameter twelve, so the search caps the phase-1 depth there.
const P1_MAX = 12;
const FIRST_TOTALS = [22, 24];
const FIRST_BUDGET = 3000000;
const IMPROVE_BUDGET = 3000000;
const IMPROVE_FLOOR = 17;

let nodes = 0;
let nodeLimit = 0;
let aborted = false;
let searchTotalLimit = 0;
let phase2Depth = 0;
let result: number[] | null = null;
let startCube: CubeState = solvedCube();
const scratch: CubeState = solvedCube();
const seq = new Int32Array(64); // phase-1 path, as move numbers
const seq2 = new Int32Array(64); // phase-2 path, as indices into P2_MOVES

export let lastSearchNodes = 0;
export let lastSearchAborted = false;
export let lastSolutionPhase1 = -1;

// The parent computes each child's heuristic before recursing, so a child
// that the pruning tables already rule out costs no call at all; a node is
// only entered when it is known to be worth expanding. That keeps the node
// count (the work budget) honest and the search fast.

// Tries to finish the cube from a phase-1-solved node: `depth` is the
// length of the phase-1 path in seq. Replays the path, then searches inside
// the subgroup with the remaining moves. On success `result` holds the full
// solution and the function returns true.
function tryPhase2(depth: number): boolean {
  scratch.cp = startCube.cp.slice();
  scratch.co = startCube.co.slice();
  scratch.ep = startCube.ep.slice();
  scratch.eo = startCube.eo.slice();
  for (let i = 0; i < depth; i++) applyMove(scratch, seq[i]);
  const rem = searchTotalLimit - depth;
  if (rem < 0) return false;
  const cp = cpOf(scratch.cp);
  const ep = epOf8(scratch.ep);
  const sp = spOf(scratch.ep);
  let h = sliceCornerPrun[sp * CP_N + cp];
  if (h <= rem) {
    const a = sliceEdgePrun[sp * EP_N + ep];
    if (a > h) h = a;
  }
  if (h > rem) return false;
  if (h === 0) {
    phase2Depth = 0;
  } else if (!searchPhase2(cp, ep, sp, 0, rem, -1, h)) {
    return false;
  }
  lastSolutionPhase1 = depth;
  result = [];
  for (let i = 0; i < depth; i++) result.push(seq[i]);
  for (let i = 0; i < phase2Depth; i++) result.push(P2_MOVES[seq2[i]]);
  return true;
}

// Depth-first search inside the subgroup: (cp, ep, sp) to (0, 0, 0) within
// `limit` moves. `h` is this node's heuristic, already known to be above
// zero and within reach. On success seq2[0..phase2Depth) holds the moves.
function searchPhase2(
  cp: number,
  ep: number,
  sp: number,
  depth: number,
  limit: number,
  prevFace: number,
  h: number,
): boolean {
  if (aborted) return false;
  nodes++;
  if (nodes > nodeLimit) {
    aborted = true;
    return false;
  }
  for (let pm = 0; pm < 10; pm++) {
    if (P2_FACE[pm] === prevFace) continue;
    const cp2 = cpMove[cp * 10 + pm];
    const ep2 = epMove[ep * 10 + pm];
    const sp2 = spMove[sp * 10 + pm];
    const rem2 = limit - depth - 1;
    let h2 = sliceCornerPrun[sp2 * CP_N + cp2];
    if (h2 > rem2) continue;
    const a = sliceEdgePrun[sp2 * EP_N + ep2];
    if (a > h2) {
      h2 = a;
      if (h2 > rem2) continue;
    }
    seq2[depth] = pm;
    if (h2 === 0) {
      phase2Depth = depth + 1;
      return true;
    }
    if (searchPhase2(cp2, ep2, sp2, depth + 1, limit, P2_FACE[pm], h2)) return true;
    if (aborted) return false;
  }
  return false;
}

// Depth-first search for a phase-1 solution: (twist, flip, slice) to
// (0, 0, SLICE_GOAL) within `maxDepth` moves. `h` is this node's heuristic,
// already known to be above zero and within reach. At every subgroup state
// reached it tries to finish the cube with the remaining moves.
function searchPhase1(
  tw: number,
  fl: number,
  sl: number,
  depth: number,
  maxDepth: number,
  prevFace: number,
  h: number,
): boolean {
  if (aborted) return false;
  nodes++;
  if (nodes > nodeLimit) {
    aborted = true;
    return false;
  }
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    const tw2 = twistMove[tw * 18 + m];
    const fl2 = flipMove[fl * 18 + m];
    const sl2 = sliceMove[sl * 18 + m];
    const rem2 = maxDepth - depth - 1;
    let h2 = sliceFlipPrun[sl2 * FLIP_N + fl2];
    if (h2 > rem2) continue;
    const a = sliceTwistPrun[sl2 * TWIST_N + tw2];
    if (a > h2) {
      h2 = a;
      if (h2 > rem2) continue;
    }
    const b = twistFlipPrun[tw2 * FLIP_N + fl2];
    if (b > h2) {
      h2 = b;
      if (h2 > rem2) continue;
    }
    seq[depth] = m;
    if (h2 === 0) {
      if (tryPhase2(depth + 1)) return true;
    } else if (searchPhase1(tw2, fl2, sl2, depth + 1, maxDepth, face, h2)) {
      return true;
    }
    if (aborted) return false;
  }
  return false;
}

// Searches for a solution of at most `total` moves, or null when the search
// proves there is none (within the phase-1 depth cap) or the node budget
// runs out (then `aborted` is set).
export function searchTotal(total: number, budget: number): number[] | null {
  nodes = 0;
  nodeLimit = budget;
  aborted = false;
  searchTotalLimit = total;
  result = null;
  const p1max = Math.min(P1_MAX, total);
  const tw = twistOf(startCube.co);
  const fl = flipOf(startCube.eo);
  const sl = sliceOf(startCube.ep);
  let h = sliceFlipPrun[sl * FLIP_N + fl];
  if (h <= p1max) {
    const a = sliceTwistPrun[sl * TWIST_N + tw];
    if (a > h) h = a;
    const b = twistFlipPrun[tw * FLIP_N + fl];
    if (b > h) h = b;
  }
  if (h <= p1max) {
    if (h === 0) {
      tryPhase2(0);
    } else {
      searchPhase1(tw, fl, sl, 0, p1max, -1, h);
    }
  }
  lastSearchNodes = nodes;
  lastSearchAborted = aborted;
  return result;
}

// Solves one cube, returning the move numbers of the best solution found.
export function solveCube(facelets: string): number[] {
  const cube = parseFacelets(facelets);
  if (cube === null) return [];
  if (isSolved(cube)) return [];
  startCube = cube;
  for (const total of FIRST_TOTALS) {
    const sol = searchTotal(total, FIRST_BUDGET);
    if (sol === null) continue;
    let best = sol;
    for (let target = best.length - 1; target >= IMPROVE_FLOOR; target--) {
      const shorter = searchTotal(target, IMPROVE_BUDGET);
      if (shorter === null) break;
      best = shorter;
    }
    return best;
  }
  return [];
}

// ---------------------------------------------------------------------------
// Entry point: solve every cube in the input directory.
function main(): void {
  initTables();
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(inputDir).sort()) {
    let moves: number[] = [];
    try {
      const facelets = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
      moves = solveCube(facelets);
    } catch {
      moves = [];
    }
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}

const entryPath = fileURLToPath(import.meta.url);
// resolve() (unlike join()) handles an absolute argv[1] correctly, so the
// entry point runs whether it is invoked as `node main.ts` or as
// `node /bot/main.ts`, as the grader does.
const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath === entryPath) main();
