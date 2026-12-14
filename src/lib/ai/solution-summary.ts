import { MAX_CHAT_TOOL_OUTPUT_BYTES } from "@/lib/ai/chat-limits"
import type { Solution } from "@/lib/game/types"

const SAMPLE_SIZE = 4
const RECOMMENDATION_TEXT_BYTES = 2 * 1024

function sample<T>(items: T[]) {
  return {
    total: items.length,
    shown: items.slice(0, SAMPLE_SIZE),
    omitted: Math.max(0, items.length - SAMPLE_SIZE),
  }
}

function byteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength
}

function boundedText(text: string) {
  const encoder = new TextEncoder()
  const originalBytes = encoder.encode(text).byteLength
  if (originalBytes <= RECOMMENDATION_TEXT_BYTES) {
    return { text, truncated: false, omittedBytes: 0 }
  }

  let usedBytes = 0
  let bounded = ""
  for (const character of text) {
    const characterBytes = encoder.encode(character).byteLength
    if (usedBytes + characterBytes > RECOMMENDATION_TEXT_BYTES) break
    bounded += character
    usedBytes += characterBytes
  }
  return {
    text: bounded,
    truncated: true,
    omittedBytes: originalBytes - usedBytes,
  }
}

function compactRecommendation(solution: Solution) {
  return {
    yourPlayerId: solution.recommendation.yourPlayerId,
    yourActionIds: solution.recommendation.yourActionIds,
    mixture: solution.recommendation.mixture,
    headline: boundedText(solution.recommendation.headline),
    reasoning: boundedText(solution.recommendation.reasoning),
    dependsOn: boundedText(solution.recommendation.dependsOn),
  }
}

export function solutionSummaryForChat(solution: Solution) {
  const summary = {
    complete: solution.complete,
    missingPayoffCount: solution.missingPayoffCount,
    profileCount: solution.profileCount,
    strictlyDominated: sample(solution.strictlyDominated),
    weaklyDominated: sample(solution.weaklyDominated),
    elimination: sample(solution.elimination),
    survivingActionIds: solution.survivingActionIds,
    bestResponses: sample(solution.bestResponses),
    pureEquilibria: sample(solution.pureEquilibria),
    mixedEquilibria: sample(solution.mixedEquilibria),
    mixedSearched: solution.mixedSearched,
    stackelberg: {
      available: solution.stackelberg.available,
      reason: solution.stackelberg.reason,
      outcomes: sample(solution.stackelberg.outcomes),
    },
    payoffDominantKeys: sample(solution.payoffDominantKeys),
    riskDominantKey: solution.riskDominantKey,
    recommendation: compactRecommendation(solution),
    note: "Each shown array is a bounded sample; use total and omitted for cardinality.",
  }

  if (byteLength(summary) <= MAX_CHAT_TOOL_OUTPUT_BYTES) return summary

  const countsOnly = {
    complete: solution.complete,
    missingPayoffCount: solution.missingPayoffCount,
    profileCount: solution.profileCount,
    counts: {
      strictlyDominated: solution.strictlyDominated.length,
      weaklyDominated: solution.weaklyDominated.length,
      bestResponses: solution.bestResponses.length,
      pureEquilibria: solution.pureEquilibria.length,
      mixedEquilibria: solution.mixedEquilibria.length,
      stackelbergOutcomes: solution.stackelberg.outcomes.length,
    },
    recommendation: compactRecommendation(solution),
    detailsOmitted: true,
    note: "Detailed solver output exceeded the chat budget. Do not invent omitted details.",
  }
  if (byteLength(countsOnly) <= MAX_CHAT_TOOL_OUTPUT_BYTES) return countsOnly

  return {
    complete: solution.complete,
    missingPayoffCount: solution.missingPayoffCount,
    profileCount: solution.profileCount,
    detailsOmitted: true,
    note: "Solver details exceeded the chat budget. Ask the user to simplify the worksheet.",
  }
}
