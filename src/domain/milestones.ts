export const milestoneEvents = ["planned", "achieved", "delayed", "missed"] as const;
export const milestoneStatuses = [
  "open", "unconfirmed", "achieved", "achieved-late", "delayed", "missed", "conflicting", "no-baseline"
] as const;
type Status = typeof milestoneStatuses[number];
type Event = { date: string; event: typeof milestoneEvents[number] };

export function requiresReassessment(item: { status: Status }) {
  return item.status !== "open" && item.status !== "achieved";
}

export function milestoneStatus(
  item: { dueDate: string; events: readonly Event[] },
  cutoff: string
): Status {
  const ordered = [...item.events].sort((a, b) => a.date.localeCompare(b.date));
  const plan = ordered.find((event) => event.event === "planned");
  if (!plan) return "no-baseline";
  const updates = ordered.filter((event) => event.event !== "planned");
  const last = updates.at(-1);
  if (!last) return cutoff > item.dueDate ? "unconfirmed" : "open";
  if (updates.some((event) => event.date < plan.date ||
      (event.date === last.date && event.event !== last.event) ||
      (event.event === "achieved" && last.event !== "achieved"))) return "conflicting";
  if (last.event === "achieved") {
    const first = updates.find((event) => event.event === "achieved");
    return first && first.date <= item.dueDate ? "achieved" : "achieved-late";
  }
  return last.event === "delayed" ? "delayed" : "missed";
}
