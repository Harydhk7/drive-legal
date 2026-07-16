/**
 * resolver.ts — on-device port of backend/violation_resolver.py
 * ─────────────────────────────────────────────────────────────
 * Deterministic keyword → violation_code resolver. Same scoring as the server
 * so an offline match ranks identically to an online one.
 */

import { getViolation, norm, vioByBucket, violationsByKeyword } from './graph';

// Same stopword list as violation_resolver._STOPWORDS ("without" intentionally
// kept high-signal; "with" kept as a stopword).
const STOPWORDS = new Set([
  'a', 'an', 'and', 'the', 'of', 'or', 'to', 'in', 'on', 'at', 'for',
  'with', 'is', 'was', 'were', 'be', 'by', 'from', 'i', 'my',
  'me', 'we', 'you', 'your', 'any', 'no', 'not', 'do', 'did', 'but',
  'this', 'that', 'these', 'those', 'as', 'if', 'so', 'it', 'its',
  'got', 'get', 'gotten', 'have', 'has', 'had', 'vehicle', 'vehicles',
  'driver', 'drivers', 'police', 'fine', 'fines', 'penalty',
  'using', 'use', 'used', 'want', 'need', 'know', 'tell', 'code', 'write',
]);

// Generic action verbs — filler that must NOT create phrase matches on its own.
const ACTION_VERBS = new Set([
  'parked', 'driving', 'drove', 'driven', 'riding', 'rode', 'ridden',
  'went', 'going', 'gone', 'moving', 'moved', 'stopped', 'standing', 'waiting',
]);

function tokens(text: string): string[] {
  return text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

// Canonical-intent anchors — mirror violation_resolver._INTENT_ANCHORS. Break
// "common word" ties (e.g. "speed" appears in 6 violation names) by promoting the
// generic violation. Only fires if the code is already a scored candidate.
const INTENT_ANCHORS: Array<[RegExp, string, RegExp]> = [
  [
    /\b(speed\w*|too fast|driving fast|riding fast|rash driving)\b/i,
    'SPEED_OVER_LMV',
    /\b(racing|race|stunt|wheelie|drift\w*|jammer|detector|radar|ev|electric|low[\s-]?speed)\b/i,
  ],
];

export type Ranked = [string, number][];

/** Faithful port of ViolationResolver.resolve. */
export function resolve(
  text: string,
  roadBucket?: string | null,
  vehicleFineClass?: string | null,
): Ranked {
  if (!text) return [];
  const nText = norm(text);
  if (!nText) return [];
  const nPadded = ` ${nText} `;

  const kwIndex = violationsByKeyword();
  const scores: Record<string, number> = {};

  // 1. Exact / substring phrase hits
  for (const [kw, vcodes] of Object.entries(kwIndex)) {
    if (!kw || kw.length < 3) continue;
    if (nPadded.includes(kw) || kw === nText) {
      const bonus = (nPadded.includes(` ${kw} `) || kw === nText) ? 5 : 3;
      for (const vc of vcodes) scores[vc] = (scores[vc] ?? 0) + bonus;
    }
  }

  // 2. Per-token overlap
  const textTokens = new Set(tokens(text).filter((t) => !STOPWORDS.has(t) && t.length > 2));
  if (textTokens.size) {
    for (const [kw, vcodes] of Object.entries(kwIndex)) {
      const kwTokens = new Set(tokens(kw).filter((t) => !STOPWORDS.has(t) && t.length > 2));
      if (!kwTokens.size) continue;
      let overlap = 0;
      for (const t of textTokens) if (kwTokens.has(t)) overlap++;
      if (overlap) {
        for (const vc of vcodes) scores[vc] = (scores[vc] ?? 0) + overlap;
      }
    }
  }

  // 2.5 Phrase match — a distinctive multi-word phrase (pointing to exactly one
  // violation) that appears verbatim in a keyword is a strong, specific signal
  // that single-token overlap gets wrong (e.g. "no parking").
  const toks = nText.split(' ');
  const phrases: string[] = [];
  for (let i = 0; i < toks.length - 1; i++) {
    phrases.push(`${toks[i]} ${toks[i + 1]}`);
    if (i < toks.length - 2) phrases.push(`${toks[i]} ${toks[i + 1]} ${toks[i + 2]}`);
  }
  const phr = phrases.filter((p) =>
    p.split(' ').some((w) => w.length >= 4 && !STOPWORDS.has(w) && !ACTION_VERBS.has(w)));
  if (phr.length) {
    const phraseHits: Record<string, Set<string>> = {};
    for (const [kw, vcodes] of Object.entries(kwIndex)) {
      if (!kw || kw.length < 5) continue;
      for (const p of phr) {
        if (kw.includes(p)) {
          if (!phraseHits[p]) phraseHits[p] = new Set();
          for (const vc of vcodes) phraseHits[p].add(vc);
        }
      }
    }
    const toBoost = new Set<string>();
    for (const codes of Object.values(phraseHits)) {
      if (codes.size === 1) for (const vc of codes) toBoost.add(vc);
    }
    for (const vc of toBoost) scores[vc] = (scores[vc] ?? 0) + 6;
  }

  if (Object.keys(scores).length === 0) return [];

  // 3. Bucket + vehicle relevance bonuses
  const bucketSet = new Set(roadBucket ? vioByBucket(roadBucket) : []);
  for (const vc of Object.keys(scores)) {
    const nid = `vio:${vc}`;
    if (roadBucket && bucketSet.has(nid)) scores[vc] += 2;
    if (vehicleFineClass) {
      const node = getViolation(vc);
      const va = (node && node.vehicle_applicability) || ['ALL'];
      if ((va.length === 1 && va[0] === 'ALL') || va.includes(vehicleFineClass)) {
        scores[vc] += 1;
      }
    }
  }

  // 4. Canonical-intent anchor — promote the generic violation to a dominant,
  // deterministic score so "common word" ties don't dump a wall of chips.
  for (const [trigger, code, exclusion] of INTENT_ANCHORS) {
    if (!(code in scores)) continue;
    if (!trigger.test(text)) continue;
    if (exclusion.test(text)) continue;
    let runnerMax = 0;
    for (const [vc, s] of Object.entries(scores)) {
      if (vc !== code && s > runnerMax) runnerMax = s;
    }
    scores[code] = Math.max(scores[code], runnerMax * 2 + 2);
  }

  return Object.entries(scores).sort((a, b) => b[1] - a[1]);
}

/** Faithful port of ViolationResolver.is_deterministic. */
export function isDeterministic(ranked: Ranked): boolean {
  if (!ranked.length) return false;
  if (ranked.length === 1) return ranked[0][1] >= 3;
  const top = ranked[0][1];
  const runner = ranked[1][1];
  return top >= 3 && top >= 2 * Math.max(runner, 1);
}

// Splits a free-text message into clauses that may each describe a distinct
// violation ("I was drunk and jumped the red light" -> 2 clauses). Used by
// resolveMulti only — never used to change scoring for the single-clause case.
const CLAUSE_SPLIT_RE = /\b(?:and also|and|also|plus|as well as|along with)\b|[,;]/i;

/** Faithful port of ViolationResolver.resolve_multi.
 *
 * Detects every DISTINCT, independently-deterministic violation mentioned in
 * one message. A single incident can carry more than one chargeable offence,
 * and each must be fined separately under Indian traffic law. We split on
 * connector words/punctuation and resolve each clause on its own: a clause's
 * top match only counts if it is deterministic *for that clause alone*. This
 * keeps alternate phrasings of the SAME violation (whose combined text is one
 * dominant match) from being double-counted as two violations, while still
 * surfacing genuinely separate ones — including a violation mentioned
 * alongside incident/accident language that would otherwise be dropped
 * entirely by an accident-only reply.
 */
export function resolveMulti(
  text: string,
  roadBucket?: string | null,
  vehicleFineClass?: string | null,
  maxViolations = 3,
): Ranked {
  if (!text) return [];
  const clauses = text.split(CLAUSE_SPLIT_RE).map((c) => c.trim()).filter(Boolean);
  const effClauses = clauses.length ? clauses : [text];

  const found: Ranked = [];
  const seen = new Set<string>();
  for (const clause of effClauses) {
    const ranked = resolve(clause, roadBucket, vehicleFineClass);
    if (!ranked.length || !isDeterministic(ranked)) continue;
    const [code, score] = ranked[0];
    if (seen.has(code)) continue;
    seen.add(code);
    found.push([code, score]);
    if (found.length >= maxViolations) break;
  }
  return found;
}
