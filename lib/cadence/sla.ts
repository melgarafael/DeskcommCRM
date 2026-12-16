export interface SlaConfig {
  max_response_time_minutes: number;
  warning_threshold_minutes: number;
}

export function getDefaultSlaConfig(): SlaConfig {
  return {
    max_response_time_minutes: 60,
    warning_threshold_minutes: 30,
  };
}

export function calculateSlaStatus(
  leadCreatedAt: string,
  firstContactAt: string | null,
  config: SlaConfig
): {
  elapsed_minutes: number;
  status: "ok" | "warning" | "breached";
  first_contact_minutes: number | null;
} {
  const now = new Date();
  const created = new Date(leadCreatedAt);
  const elapsedMs = firstContactAt
    ? new Date(firstContactAt).getTime() - created.getTime()
    : now.getTime() - created.getTime();
  const elapsed_minutes = Math.round(elapsedMs / 60000);

  let status: "ok" | "warning" | "breached" = "ok";
  if (!firstContactAt) {
    if (elapsed_minutes >= config.max_response_time_minutes) status = "breached";
    else if (elapsed_minutes >= config.warning_threshold_minutes) status = "warning";
  }

  return {
    elapsed_minutes,
    status,
    first_contact_minutes: firstContactAt
      ? Math.round((new Date(firstContactAt).getTime() - created.getTime()) / 60000)
      : null,
  };
}
