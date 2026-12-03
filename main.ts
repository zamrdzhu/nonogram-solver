// Nonogram solver for make.fun "Build the best nonogram solver, 2 December 2026".
//
// Strategy: exact line solving by dynamic programming (every placement of a
// line's blocks weighed, cells every placement agrees on are forced),
// worklist propagation to a fixed point, then depth-first search that
// branches on whole-line placements whenever a line has few placements left
// (each placement fixes many cells at once) and otherwise on the single most
// informative unknown cell (fill share closest to a coin flip).
//
// Fully deterministic: every budget is a counter of line analyses, never the
// wall clock, so two runs write byte-identical files. Reads
// /input/<id>/puzzle.txt, writes /output/<id>/solution.txt for each id.
// Local run: MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;
// Placement counts are capped; only ratios and small-count comparisons use them.
const CAP = 1000000;
// A line with at most this many placements is probed placement by placement.
const PROBE_PLACEMENT_MAX = 64;

// --- line solving -----------------------------------------------------------
// Reusable scratch, sized for the largest line seen so far. solveLine's
// forward/backward tables are boolean; countLine's also carry capped counts.
let SCRATCH_N = 0;
let SCRATCH_K = 0;
let fwd: Uint8Array;
let bwd: Uint8Array;
let cntF: Float64Array;
let cntB: Float64Array;
let empPref: Int32Array;
let filPref: Int32Array;
let canEmptyArr: Uint8Array;
let fillDiff: Float64Array;
let fracArr: Float64Array;

function ensureScratch(n: number, k: number): void {
  if (n <= SCRATCH_N && k <= SCRATCH_K) return;
  const N = Math.max(n, SCRATCH_N, 16);
  const K = Math.max(k, SCRATCH_K, 4);
  SCRATCH_N = N;
  SCRATCH_K = K;
  const w = (K + 1) * (N + 1);
  fwd = new Uint8Array(w);
  bwd = new Uint8Array(w);
  cntF = new Float64Array(w);
  cntB = new Float64Array(w);
  empPref = new Int32Array(N + 1);
  filPref = new Int32Array(N + 1);
  canEmptyArr = new Uint8Array(N);
  fillDiff = new Float64Array(N + 1);
  fracArr = new Float64Array(N);
}

function prefixCounts(vals: Uint8Array, n: number): void {
  empPref[0] = 0;
  filPref[0] = 0;
  for (let i = 0; i < n; i++) {
    empPref[i + 1] = empPref[i] + (vals[i] === EMPTY ? 1 : 0);
    filPref[i + 1] = filPref[i] + (vals[i] === FILLED ? 1 : 0);
  }
}

// One line solved exactly: `vals` (length n) against `clue`. Writes the cells
// every placement of the clue agrees on into `out` (leaving the rest as in
// `vals`) and answers true, or false when no placement fits.
function solveLine(vals: Uint8Array, n: number, clue: number[], out: Uint8Array): boolean {
  const k = clue.length;
  ensureScratch(n, k);
  prefixCounts(vals, n);
  const W = SCRATCH_N + 1;
  const noEmpty = (a: number, b: number): boolean => empPref[b] - empPref[a] === 0;
  const noFilled = (a: number, b: number): boolean => filPref[b] - filPref[a] === 0;
  // Boundary cells the recurrences read but never write: no block fits in an
  // empty span, so they are 0 (stale values from an earlier call would leak).
  for (let j = 1; j <= k; j++) fwd[j * W] = 0;
  for (let j = 0; j < k; j++) bwd[j * W + n] = 0;
  // fwd[j * W + i]: blocks 0..j-1 fit in [0, i).
  for (let i = 0; i <= n; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1]!;
    const base = j * W;
    const prev = (j - 1) * W;
    for (let i = 1; i <= n; i++) {
      let ok = fwd[base + i - 1] === 1 && vals[i - 1] !== FILLED ? 1 : 0;
      const s = i - len;
      if (ok === 0 && s >= 0 && noEmpty(s, i)) {
        if (j === 1) ok = fwd[s] === 1 ? 1 : 0;
        else ok = s >= 1 && vals[s - 1] !== FILLED && fwd[prev + s - 1] === 1 ? 1 : 0;
      }
      fwd[base + i] = ok;
    }
  }
  if (fwd[k * W + n] !== 1) return false;
  // bwd[j * W + i]: blocks j..k-1 fit in [i, n).
  for (let i = 0; i <= n; i++) bwd[k * W + i] = noFilled(i, n) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j]!;
    const base = j * W;
    const next = (j + 1) * W;
    for (let i = n - 1; i >= 0; i--) {
      let ok = vals[i] !== FILLED && bwd[base + i + 1] === 1 ? 1 : 0;
      const e = i + len;
      if (ok === 0 && e <= n && noEmpty(i, e)) {
        if (j === k - 1) ok = bwd[k * W + e] === 1 ? 1 : 0;
        else ok = e < n && vals[e] !== FILLED && bwd[next + e + 1] === 1 ? 1 : 0;
      }
      bwd[base + i] = ok;
    }
  }
  for (let c = 0; c < n; c++) canEmptyArr[c] = 0;
  for (let c = 0; c < n; c++) {
    if (vals[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W + c] === 1 && bwd[j * W + c + 1] === 1) {
        canEmptyArr[c] = 1;
        break;
      }
    }
  }
  for (let c = 0; c <= n; c++) fillDiff[c] = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j]!;
    for (let s = 0; s + len <= n; s++) {
      if (!noEmpty(s, s + len)) continue;
      const left = j === 0 ? fwd[s] === 1 : s >= 1 && vals[s - 1] !== FILLED && fwd[j * W + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right = j === k - 1 ? bwd[k * W + e] === 1 : e < n && vals[e] !== FILLED && bwd[(j + 1) * W + e + 1] === 1;
      if (!right) continue;
      fillDiff[s] += 1;
      fillDiff[e] -= 1;
    }
  }
  let run = 0;
  for (let c = 0; c < n; c++) {
    run += fillDiff[c];
    const f = run > 0;
    const e = canEmptyArr[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? vals[c] : f ? FILLED : EMPTY;
  }
  return true;
}

// --- placement counting -----------------------------------------------------
// Counts the placements of `clue` in `vals` (capped at CAP) and the share of
// them filling each unknown cell. Returns { feasible, total, frac } where
// frac[c] is -1 for known cells. Used only to pick branch lines and cells.
function countLine(vals: Uint8Array, n: number, clue: number[]): { feasible: boolean; total: number; frac: Float64Array } {
  const k = clue.length;
  ensureScratch(n, k);
  prefixCounts(vals, n);
  const W = SCRATCH_N + 1;
  const noEmpty = (a: number, b: number): boolean => empPref[b] - empPref[a] === 0;
  const noFilled = (a: number, b: number): boolean => filPref[b] - filPref[a] === 0;
  // Boundary cells the recurrences read but never write: no block fits in an
  // empty span, so they are 0 (stale values from an earlier call would leak).
  for (let j = 1; j <= k; j++) cntF[j * W] = 0;
  for (let j = 0; j < k; j++) cntB[j * W + n] = 0;
  for (let i = 0; i <= n; i++) {
    cntF[i] = noFilled(0, i) ? 1 : 0;
  }
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1]!;
    const base = j * W;
    const prev = (j - 1) * W;
    for (let i = 1; i <= n; i++) {
      let cnt = 0;
      if (vals[i - 1] !== FILLED && cntF[base + i - 1] > 0) cnt += cntF[base + i - 1];
      const s = i - len;
      if (s >= 0 && noEmpty(s, i)) {
        if (j === 1) {
          if (cntF[s] > 0) cnt += cntF[s];
        } else if (s >= 1 && vals[s - 1] !== FILLED && cntF[prev + s - 1] > 0) {
          cnt += cntF[prev + s - 1];
        }
      }
      cntF[base + i] = cnt > CAP ? CAP : cnt;
    }
  }
  const total = cntF[k * W + n];
  if (total <= 0) return { feasible: false, total: 0, frac: fracArr };
  for (let i = 0; i <= n; i++) {
    cntB[k * W + i] = noFilled(i, n) ? 1 : 0;
  }
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j]!;
    const base = j * W;
    const next = (j + 1) * W;
    for (let i = n - 1; i >= 0; i--) {
      let cnt = 0;
      if (vals[i] !== FILLED && cntB[base + i + 1] > 0) cnt += cntB[base + i + 1];
      const e = i + len;
      if (e <= n && noEmpty(i, e)) {
        if (j === k - 1) {
          if (cntB[k * W + e] > 0) cnt += cntB[k * W + e];
        } else if (e < n && vals[e] !== FILLED && cntB[next + e + 1] > 0) {
          cnt += cntB[next + e + 1];
        }
      }
      cntB[base + i] = cnt > CAP ? CAP : cnt;
    }
  }
  for (let c = 0; c <= n; c++) fillDiff[c] = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j]!;
    for (let s = 0; s + len <= n; s++) {
      if (!noEmpty(s, s + len)) continue;
      let pre: number;
      if (s === 0) {
        if (j !== 0) continue;
        pre = 1;
      } else {
        if (vals[s - 1] === FILLED) continue;
        pre = cntF[j * W + s - 1];
        if (pre <= 0) continue;
      }
      const e = s + len;
      let suf: number;
      if (e === n) {
        if (j + 1 !== k) continue;
        suf = 1;
      } else {
        if (vals[e] === FILLED) continue;
        suf = cntB[(j + 1) * W + e + 1];
        if (suf <= 0) continue;
      }
      const w = Math.min(pre * suf, CAP);
      fillDiff[s] += w;
      fillDiff[e] -= w;
    }
  }
  let run = 0;
  for (let c = 0; c < n; c++) {
    run += fillDiff[c];
    fracArr[c] = vals[c] === UNKNOWN ? Math.min(run, CAP) / total : -1;
  }
  return { feasible: true, total, frac: fracArr };
}

// Enumerates the placements of `clue` in `vals` as arrays of block starts
// (at most `cap` of them). Only placements consistent with the known cells.
function enumPlacements(vals: Uint8Array, n: number, clue: number[], cap: number): number[][] {
  const out: number[][] = [];
  const k = clue.length;
  prefixCounts(vals, n);
  const starts: number[] = [];
  const rec = (j: number, pos: number): void => {
    if (out.length >= cap) return;
    // pos can pass n when the previous block ends at the line's end.
    const p = pos > n ? n : pos;
    if (j === k) {
      if (filPref[n] - filPref[p] === 0) out.push(starts.slice());
      return;
    }
    const len = clue[j]!;
    for (let s = p; s + len <= n; s++) {
      if (out.length >= cap) return;
      // No filled cell may sit uncovered before this block.
      if (filPref[s] - filPref[p] > 0) break;
      if (j > 0 && vals[s - 1] === FILLED) continue;
      if (empPref[s + len] - empPref[s] > 0) continue;
      // The cell right after a block is its separator: it must be empty
      // (or the line ends), or the block would have to run longer.
      if (s + len < n && vals[s + len] === FILLED) continue;
      starts.push(s);
      rec(j + 1, s + len + 1);
      starts.pop();
    }
  };
  rec(0, 0);
  return out;
}

// --- propagation ------------------------------------------------------------
// Worklist propagation over rows and columns. `st.work` counts line analyses
// (the deterministic budget). Returns 'solved' | 'stuck' | 'contradiction';
// sets st.aborted when the work budget runs out mid-propagation.
type PropStatus = 'solved' | 'stuck' | 'contradiction';
interface State {
  work: number;
  workLimit: number;
  unknown: number;
  aborted: boolean;
}

function propagate(
  grid: Uint8Array,
  W: number,
  H: number,
  rows: number[][],
  cols: number[][],
  st: State,
  initRows: number[],
  initCols: number[],
): PropStatus {
  const rowQ = initRows.slice();
  const colQ = initCols.slice();
  const inRow = new Uint8Array(H);
  const inCol = new Uint8Array(W);
  for (const r of rowQ) inRow[r] = 1;
  for (const c of colQ) inCol[c] = 1;
  const line = new Uint8Array(Math.max(W, H));
  const out = new Uint8Array(Math.max(W, H));
  let head = 0;
  let chead = 0;
  while (head < rowQ.length || chead < colQ.length) {
    while (head < rowQ.length) {
      const r = rowQ[head++]!;
      inRow[r] = 0;
      for (let c = 0; c < W; c++) line[c] = grid[r * W + c]!;
      st.work++;
      if (st.work > st.workLimit) {
        st.aborted = true;
        return 'stuck';
      }
      if (!solveLine(line, W, rows[r]!, out)) return 'contradiction';
      for (let c = 0; c < W; c++) {
        if (out[c] !== line[c]) {
          grid[r * W + c] = out[c]!;
          st.unknown--;
          if (!inCol[c]) {
            colQ.push(c);
            inCol[c] = 1;
          }
        }
      }
    }
    while (chead < colQ.length) {
      const c = colQ[chead++]!;
      inCol[c] = 0;
      for (let r = 0; r < H; r++) line[r] = grid[r * W + c]!;
      st.work++;
      if (st.work > st.workLimit) {
        st.aborted = true;
        return 'stuck';
      }
      if (!solveLine(line, H, cols[c]!, out)) return 'contradiction';
      for (let r = 0; r < H; r++) {
        if (out[r] !== line[r]) {
          grid[r * W + c] = out[r]!;
          st.unknown--;
          if (!inRow[r]) {
            rowQ.push(r);
            inRow[r] = 1;
          }
        }
      }
    }
  }
  return st.unknown === 0 ? 'solved' : 'stuck';
}

// --- search -----------------------------------------------------------------
// Trial propagation on a copy: `apply` sets cells in the copy and reports the
// dirty rows/cols and how many cells it set. The trial's unknown-count changes
// belong to the copy, so the state's count is restored afterwards; work spent
// counts toward the budget and an abort persists.
function trial(
  grid: Uint8Array,
  W: number,
  H: number,
  rows: number[][],
  cols: number[][],
  st: State,
  apply: (g: Uint8Array) => { rows: number[]; cols: number[]; set: number },
): { status: PropStatus; grid: Uint8Array } {
  const next = grid.slice();
  const change = apply(next);
  const savedUnknown = st.unknown;
  st.unknown = savedUnknown - change.set;
  const res = propagate(next, W, H, rows, cols, st, change.rows, change.cols);
  st.unknown = savedUnknown;
  if (st.aborted) return { status: 'stuck', grid: next };
  return { status: res, grid: next };
}

// Apply one placement of a line's clue to a grid copy: blocks filled, the
// rest of the line empty. Reports the perpendicular lines that changed.
function applyPlacement(
  g: Uint8Array,
  W: number,
  isRow: boolean,
  idx: number,
  n: number,
  clue: number[],
  starts: number[],
): { rows: number[]; cols: number[]; set: number } {
  const filled = new Uint8Array(n);
  for (let j = 0; j < clue.length; j++) {
    for (let t = 0; t < clue[j]!; t++) filled[starts[j]! + t] = 1;
  }
  const rows: number[] = [];
  const cols: number[] = [];
  let set = 0;
  for (let i = 0; i < n; i++) {
    const id = isRow ? idx * W + i : i * W + idx;
    if (g[id] !== UNKNOWN) continue;
    g[id] = filled[i] ? FILLED : EMPTY;
    set++;
    if (isRow) cols.push(i);
    else rows.push(i);
  }
  return { rows, cols, set };
}

// The branch line: among the rows/columns with the fewest unknown cells, the
// one with the fewest placements of its clue. `frac` is a copy (the counting
// DP's scratch is shared between calls).
interface BranchChoice {
  isRow: boolean;
  idx: number;
  n: number;
  clue: number[];
  line: Uint8Array;
  total: number;
  frac: Float64Array;
}

function chooseBranch(
  grid: Uint8Array,
  W: number,
  H: number,
  rows: number[][],
  cols: number[][],
  st: State,
): BranchChoice | null {
  const cands: { isRow: boolean; idx: number; u: number }[] = [];
  for (let r = 0; r < H; r++) {
    let u = 0;
    for (let c = 0; c < W; c++) if (grid[r * W + c] === UNKNOWN) u++;
    if (u > 0) cands.push({ isRow: true, idx: r, u });
  }
  for (let c = 0; c < W; c++) {
    let u = 0;
    for (let r = 0; r < H; r++) if (grid[r * W + c] === UNKNOWN) u++;
    if (u > 0) cands.push({ isRow: false, idx: c, u });
  }
  if (cands.length === 0) return null;
  cands.sort((a, b) => a.u - b.u);
  let best: BranchChoice | null = null;
  const take = Math.min(6, cands.length);
  for (let t = 0; t < take; t++) {
    const cand = cands[t]!;
    const n = cand.isRow ? W : H;
    const clue = cand.isRow ? rows[cand.idx]! : cols[cand.idx]!;
    const line = new Uint8Array(n);
    for (let i = 0; i < n; i++) line[i] = cand.isRow ? grid[cand.idx * W + i]! : grid[i * W + cand.idx]!;
    st.work += 3;
    if (st.work > st.workLimit) {
      st.aborted = true;
      return null;
    }
    const stats = countLine(line, n, clue);
    if (!stats.feasible) return null;
    if (!best || stats.total < best.total) {
      best = {
        isRow: cand.isRow,
        idx: cand.idx,
        n,
        clue,
        line,
        total: stats.total,
        frac: Float64Array.from(stats.frac.subarray(0, n)),
      };
    }
  }
  return best;
}

// Probe every placement of the branch line: trial-propagate each one, drop
// the ones that contradict, and force the cells every survivor agrees on.
// Mutates `grid` with the forced cells. When stuck, the surviving placements
// are returned to branch over, with the dirty lines of the cells forced
// (empty when nothing was forced).
function probePlacements(
  grid: Uint8Array,
  W: number,
  H: number,
  rows: number[][],
  cols: number[][],
  st: State,
  ch: BranchChoice,
  placements: number[][],
): {
  outcome: 'solved' | 'contradiction' | 'aborted' | 'stuck';
  survivors: number[][];
  dirtyRows: number[];
  dirtyCols: number[];
} {
  const survStarts: number[][] = [];
  const survGrids: Uint8Array[] = [];
  for (const starts of placements) {
    if (st.aborted) return { outcome: 'aborted', survivors: [], dirtyRows: [], dirtyCols: [] };
    const t = trial(grid, W, H, rows, cols, st, (g) =>
      applyPlacement(g, W, ch.isRow, ch.idx, ch.n, ch.clue, starts),
    );
    if (t.status === 'solved') {
      grid.set(t.grid);
      st.unknown = 0;
      return { outcome: 'solved', survivors: [], dirtyRows: [], dirtyCols: [] };
    }
    if (t.status === 'contradiction') continue;
    survStarts.push(starts);
    survGrids.push(t.grid);
  }
  if (st.aborted) return { outcome: 'aborted', survivors: [], dirtyRows: [], dirtyCols: [] };
  if (survGrids.length === 0) return { outcome: 'contradiction', survivors: [], dirtyRows: [], dirtyCols: [] };
  const dirtyRows: number[] = [];
  const dirtyCols: number[] = [];
  const inR = new Uint8Array(H);
  const inC = new Uint8Array(W);
  const first = survGrids[0]!;
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] !== UNKNOWN) continue;
    const v = first[i]!;
    if (v === UNKNOWN) continue;
    let agree = true;
    for (let s = 1; s < survGrids.length; s++) {
      if (survGrids[s]![i] !== v) {
        agree = false;
        break;
      }
    }
    if (!agree) continue;
    grid[i] = v;
    st.unknown--;
    const r = (i / W) | 0;
    const c = i % W;
    if (!inR[r]) {
      inR[r] = 1;
      dirtyRows.push(r);
    }
    if (!inC[c]) {
      inC[c] = 1;
      dirtyCols.push(c);
    }
  }
  return { outcome: 'stuck', survivors: survStarts, dirtyRows, dirtyCols };
}

// Full probing (standard algorithm): line-solve, then try every unknown cell
// both ways; a value that contradicts is ruled out (adopting the other
// trial's whole grid), and cells both trials agree on are forced. Repeats
// to a fixed point. Called at every search node: it cracks the medium
// puzzles outright and leaves the branch step a much smaller problem.
function countUnknown(grid: Uint8Array): number {
  let u = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) u++;
  return u;
}

function probeAll(
  grid: Uint8Array,
  W: number,
  H: number,
  rows: number[][],
  cols: number[][],
  st: State,
  initRows: number[],
  initCols: number[],
): PropStatus {
  const first = propagate(grid, W, H, rows, cols, st, initRows, initCols);
  if (first !== 'stuck') return first;
  const allRows = Array.from({ length: H }, (_, i) => i);
  const allCols = Array.from({ length: W }, (_, i) => i);
  for (let moved = true; moved; ) {
    moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      if (st.aborted) return 'stuck';
      const r = (cell / W) | 0;
      const c = cell % W;
      const a = trial(grid, W, H, rows, cols, st, (g) => {
        g[cell] = FILLED;
        return { rows: [r], cols: [c], set: 1 };
      });
      if (a.status === 'solved') {
        grid.set(a.grid);
        st.unknown = 0;
        return 'solved';
      }
      const b = trial(grid, W, H, rows, cols, st, (g) => {
        g[cell] = EMPTY;
        return { rows: [r], cols: [c], set: 1 };
      });
      if (b.status === 'solved') {
        grid.set(b.grid);
        st.unknown = 0;
        return 'solved';
      }
      if (st.aborted) return 'stuck';
      if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
      let changed = false;
      if (a.status === 'contradiction') {
        grid.set(b.grid);
        st.unknown = countUnknown(grid);
        changed = true;
      } else if (b.status === 'contradiction') {
        grid.set(a.grid);
        st.unknown = countUnknown(grid);
        changed = true;
      } else {
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] !== UNKNOWN) continue;
          const v = a.grid[i]!;
          if (v !== UNKNOWN && v === b.grid[i]) {
            grid[i] = v;
            st.unknown--;
            changed = true;
          }
        }
        if (changed) {
          const r2 = propagate(grid, W, H, rows, cols, st, allRows, allCols);
          if (r2 !== 'stuck') return r2;
        }
      }
      if (changed) moved = true;
    }
  }
  return 'stuck';
}

// Depth-first search over propagation and probing. At a stuck node the
// branch line is probed: few placements are tried whole and intersected,
// many placements fall back to probing single cells; only when probing
// forces nothing does the search branch.
function dfs(
  grid: Uint8Array,
  W: number,
  H: number,
  rows: number[][],
  cols: number[][],
  st: State,
  initRows: number[],
  initCols: number[],
  depth: number,
): boolean {
  if (st.aborted) return false;
  let rRows = initRows;
  let rCols = initCols;
  for (;;) {
    // Full probing first: it settles most nodes on its own. (Single-cell
    // probing of the branch line would only repeat what it already tried.)
    const res = probeAll(grid, W, H, rows, cols, st, rRows, rCols);
    if (res === 'solved') return true;
    if (res === 'contradiction' || st.aborted) return false;
    if (depth > 2000) return false;
    const ch = chooseBranch(grid, W, H, rows, cols, st);
    if (!ch || st.aborted) return false;
    if (ch.total <= PROBE_PLACEMENT_MAX) {
      const placements = enumPlacements(ch.line, ch.n, ch.clue, PROBE_PLACEMENT_MAX);
      if (placements.length === ch.total) {
        const pr = probePlacements(grid, W, H, rows, cols, st, ch, placements);
        if (pr.outcome === 'solved') return true;
        if (pr.outcome === 'contradiction' || pr.outcome === 'aborted') return false;
        if (pr.dirtyRows.length > 0 || pr.dirtyCols.length > 0) {
          rRows = pr.dirtyRows;
          rCols = pr.dirtyCols;
          continue;
        }
        // Probing forced nothing: branch over the surviving placements.
        for (const starts of pr.survivors) {
          const next = grid.slice();
          const change = applyPlacement(next, W, ch.isRow, ch.idx, ch.n, ch.clue, starts);
          const savedUnknown = st.unknown;
          st.unknown = savedUnknown - change.set;
          const ok = dfs(
            next,
            W,
            H,
            rows,
            cols,
            st,
            ch.isRow ? [] : change.rows,
            ch.isRow ? change.cols : [],
            depth + 1,
          );
          if (ok) {
            grid.set(next);
            return true;
          }
          st.unknown = savedUnknown;
          if (st.aborted) return false;
        }
        return false;
      }
    }
    // Many placements: branch on the most informative unknown cell of the
    // branch line (fill share nearest 1/2, likelier value first).
    let cell = -1;
    let cellScore = Infinity;
    for (let i = 0; i < ch.n; i++) {
      if (ch.line[i] !== UNKNOWN) continue;
      const f = ch.frac[i]! < 0 ? 0.5 : ch.frac[i]!;
      const d = Math.abs(f - 0.5);
      if (d < cellScore) {
        cellScore = d;
        cell = i;
      }
    }
    if (cell < 0) return false;
    const frac = ch.frac[cell]! < 0 ? 0.5 : ch.frac[cell]!;
    const first = frac >= 0.5 ? FILLED : EMPTY;
    const idx = ch.isRow ? ch.idx * W + cell : cell * W + ch.idx;
    for (const v of [first, 3 - first]) {
      const next = grid.slice();
      next[idx] = v;
      const savedUnknown = st.unknown;
      st.unknown = savedUnknown - 1;
      const ok = dfs(
        next,
        W,
        H,
        rows,
        cols,
        st,
        ch.isRow ? [ch.idx] : [cell],
        ch.isRow ? [cell] : [ch.idx],
        depth + 1,
      );
      if (ok) {
        grid.set(next);
        return true;
      }
      st.unknown = savedUnknown;
      if (st.aborted) return false;
    }
    return false;
  }
}

// Best-effort grid when the search budget runs out: fill each unknown cell by
// its row's fill share, so the answer is still in the stated format.
function guessGrid(grid: Uint8Array, W: number, H: number, rows: number[][]): void {
  const line = new Uint8Array(W);
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) line[c] = grid[r * W + c]!;
    const stats = countLine(line, W, rows[r]!);
    for (let c = 0; c < W; c++) {
      const idx = r * W + c;
      if (grid[idx] !== UNKNOWN) continue;
      const f = stats.feasible && stats.frac[c]! >= 0 ? stats.frac[c]! : 0.5;
      grid[idx] = f >= 0.5 ? FILLED : EMPTY;
    }
  }
}

function parsePuzzle(text: string): { width: number; height: number; rows: number[][]; cols: number[][] } {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0]!.trim().split(/\s+/).map(Number);
  const clue = (l: string): number[] => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + height!).map(clue);
  const cols = lines.slice(1 + height!, 1 + height! + width!).map(clue);
  return { width: width!, height: height!, rows, cols };
}

function solveOne(puzzle: { width: number; height: number; rows: number[][]; cols: number[][] }, workLimit: number): { text: string; solved: boolean; work: number } {
  const { width: W, height: H, rows, cols } = puzzle;
  const grid = new Uint8Array(W * H);
  const st: State = { work: 0, workLimit, unknown: W * H, aborted: false };
  const allRows = Array.from({ length: H }, (_, i) => i);
  const allCols = Array.from({ length: W }, (_, i) => i);
  const ok = dfs(grid, W, H, rows, cols, st, allRows, allCols, 0);
  if (!ok) guessGrid(grid, W, H, rows);
  const out: string[] = [];
  for (let r = 0; r < H; r++) {
    let s = '';
    for (let c = 0; c < W; c++) s += grid[r * W + c] === FILLED ? '#' : '.';
    out.push(s);
  }
  return { text: out.join('\n') + '\n', solved: ok, work: st.work };
}

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
// Per-instance work budget, in line analyses, by grid area. Small puzzles
// solve in a few hundred; the medium ones get headroom past what practice
// needed (76k); the big 60-70 ones do not crack within any budget that fits
// the 60 s wall, so theirs is capped to keep the whole set fast.
function workLimitFor(area: number): number {
  if (area <= 900) return 40000;
  if (area <= 2600) return 150000;
  return 75000;
}
for (const id of readdirSync(INPUT).sort()) {
  const puzzle = parsePuzzle(readFileSync(join(INPUT, id, 'puzzle.txt'), 'utf8'));
  const { text } = solveOne(puzzle, workLimitFor(puzzle.width * puzzle.height));
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'solution.txt'), text, 'utf8');
}
