// Only discrepancies about a unit's identity or whereabouts require a count answer.
export function physicalTopic(topic: string) {
  return ["critical", "locate", "identity", "history", "return", "unknown", "manifest"].includes(topic);
}

export const followUps = {
  dock: "Dock check",
  replacement: "Order a replacement",
  freight: "MARS freight claim",
  short: "Investigate short shipment",
} as const;
export type FollowUp = keyof typeof followUps;
export function missingTopic(topic: string) {
  return ["critical", "locate", "manifest"].includes(topic);
}
