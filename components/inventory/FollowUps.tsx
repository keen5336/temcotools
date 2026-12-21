import { followUps, type FollowUp } from "@/lib/property-topics";

export default function FollowUps({
  selected,
  change,
  dock = true,
}: {
  selected: FollowUp[];
  change: (items: FollowUp[]) => void;
  dock?: boolean;
}) {
  return (
    <fieldset className="space-y-2 rounded-lg bg-base-100 p-3">
      <legend className="font-semibold">Create follow-up tasks</legend>
      {(Object.keys(followUps) as FollowUp[])
        .filter((k) => dock || k !== "dock")
        .map((key) => (
          <label key={key} className="flex gap-3 items-center min-h-9 cursor-pointer">
            <input
              className="checkbox checkbox-sm checkbox-primary"
              type="checkbox"
              checked={selected.includes(key)}
              onChange={(e) =>
                change(e.target.checked ? [...selected, key] : selected.filter((t) => t !== key))
              }
            />
            {followUps[key]}
          </label>
        ))}
      <p className="text-xs">
        The team handles orders and claims separately. This records tasks in TemcoTools only.
      </p>
    </fieldset>
  );
}
