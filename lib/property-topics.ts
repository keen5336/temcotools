// Dispatch conflicts require a decision even when the unit was counted.
export function physicalTopic(topic: string) {
  return ["critical", "locate", "identity", "history", "return", "cancelledDispatch", "unknown", "manifest"].includes(topic);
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
