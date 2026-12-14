import { profileKey, type ActionProfile, type Game } from "@/lib/game/types"

function padded(value: string, length: number): string {
  return value.padEnd(length, "x")
}

export function maximumWorksheet(labelLength = 20): Game {
  const players = Array.from({ length: 4 }, (_, index) => ({
    id: `p${index}`,
    name: padded(`Player ${index}`, labelLength),
    isUser: index === 0,
  }))
  const actions = players.flatMap((player, playerIndex) =>
    Array.from({ length: 4 }, (_, actionIndex) => ({
      id: `a${playerIndex}-${actionIndex}`,
      playerId: player.id,
      label: padded(`Action ${actionIndex}`, labelLength),
    })),
  )
  const payoffs: Game["payoffs"] = {}
  for (let a = 0; a < 4; a += 1) {
    for (let b = 0; b < 4; b += 1) {
      for (let c = 0; c < 4; c += 1) {
        for (let d = 0; d < 4; d += 1) {
          const choices = [a, b, c, d]
          const profile: ActionProfile = Object.fromEntries(
            choices.map((choice, index) => [`p${index}`, `a${index}-${choice}`]),
          )
          // All ties maximize the ordinary solver result: every action is a
          // best response and every profile is a pure equilibrium.
          payoffs[profileKey(profile)] = Object.fromEntries(
            players.map((player) => [player.id, 0]),
          )
        }
      }
    }
  }
  return {
    title: "Maximum worksheet",
    decision: "Choose an action.",
    doNothing: "Wait.",
    information: "Everyone chooses together.",
    players,
    actions,
    timing: { kind: "simultaneous" },
    payoffs,
  }
}

export function longIdentifierWorksheet(): Game {
  const playerIds = [padded("player-0-", 128), padded("player-1-", 128)]
  const players = playerIds.map((id, index) => ({
    id,
    name: padded(`Player ${index}`, 200),
    isUser: index === 0,
  }))
  const actions = players.flatMap((player, playerIndex) =>
    Array.from({ length: 4 }, (_, actionIndex) => ({
      id: padded(`action-${playerIndex}-${actionIndex}-`, 128),
      playerId: player.id,
      label: padded(`Action ${actionIndex}`, 200),
    })),
  )
  const payoffs: Game["payoffs"] = {}
  for (let first = 0; first < 4; first += 1) {
    for (let second = 0; second < 4; second += 1) {
      const profile = {
        [players[0].id]: actions[first].id,
        [players[1].id]: actions[4 + second].id,
      }
      payoffs[profileKey(profile)] = {
        [players[0].id]: 0,
        [players[1].id]: 0,
      }
    }
  }
  return {
    title: padded("Long identifier worksheet", 200),
    decision: padded("Choose an action.", 2_000),
    doNothing: padded("Wait.", 2_000),
    information: padded("Everyone chooses together.", 2_000),
    players,
    actions,
    timing: { kind: "simultaneous" },
    payoffs,
  }
}
