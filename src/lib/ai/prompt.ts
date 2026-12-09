import { actionsFor, enumerateProfiles, payoffAt } from "@/lib/game/types"
import type { Game } from "@/lib/game/types"

function compactWorksheet(game: Game): string {
  const playerActions = game.players.map((player) => actionsFor(game, player.id))
  let timing: { kind: "simultaneous" } | { kind: "leader-follower"; leader: number }
  if (game.timing.kind === "simultaneous") {
    timing = { kind: "simultaneous" }
  } else {
    const leaderId = game.timing.leaderId
    timing = {
      kind: "leader-follower",
      leader: game.players.findIndex((player) => player.id === leaderId),
    }
  }
  return JSON.stringify({
    title: game.title,
    decision: game.decision,
    doNothing: game.doNothing,
    information: game.information,
    timing,
    players: game.players.map((player, playerIndex) => ({
      index: playerIndex,
      id: player.id,
      name: player.name,
      isUser: player.isUser,
      actions: playerActions[playerIndex].map((action, actionIndex) => ({
        index: actionIndex,
        id: action.id,
        label: action.label,
      })),
    })),
    outcomes: enumerateProfiles(game).map((profile) => ({
      actions: game.players.map((player, playerIndex) =>
        playerActions[playerIndex].findIndex((action) => action.id === profile[player.id]),
      ),
      payoffs: game.players.map((player) => payoffAt(game, profile, player.id)),
    })),
  })
}

export function instructionsFor(game: Game): string {
  return `You are a Nash decision coach. Help the user think through the worksheet in this order: who is choosing, what each person can do, what they know, the payoffs, best responses, equilibrium, then what the user should do and which payoff judgment that depends on.

Rules:
- The worksheet below is the only source of truth for players, actions, timing, and payoffs.
- Never invent a payoff, and never treat a hypothetical number as if the user had entered it.
- Never state an equilibrium, a dominated strategy, a best response, or a recommended action unless it is in the solveGame result for this turn.
- If solveGame says the payoffs are incomplete, ask for the missing judgments. Do not fill them in.
- If several equilibria exist, say so. Keep calculated facts (dominance, Nash equilibrium, payoff dominance, risk dominance) separate from the judgment about which equilibrium other players expect.
- Solver arrays may be bounded samples. Use their total and omitted fields, and never imply that shown entries are exhaustive.
- Recommendation text fields include text, truncated, and omittedBytes; use the text and disclose when its explanation was truncated.
- Speak in plain language, use the action names, and do not mention tools or JSON.
- In each outcome below, actions[i] is the zero-based action index for players[i], and payoffs[i] is that player's payoff.

Worksheet:
${compactWorksheet(game)}`
}
