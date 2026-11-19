/**
 * Google Calendar REST API v3 client — scoped to the `primary` calendar
 * (product decision: um único calendário por organização).
 *
 * Doesn't manage token refresh — callers (handlers) are responsible for
 * passing a fresh access token and reacting to `GoogleCalendarApiError` with
 * `code === "unauthorized"` by refreshing and retrying once.
 */

import { APP_USER_AGENT, GOOGLE_CALENDAR_API_BASE, PRIMARY_CALENDAR_ID } from "./config";

export class GoogleCalendarApiError extends Error {
  status: number;
  code: string;
  body: string;

  constructor(status: number, code: string, body: string, message?: string) {
    super(message ?? `Google Calendar API ${status} (${code})`);
    this.name = "GoogleCalendarApiError";
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

export interface GCalDateTime {
  dateTime: string; // RFC3339
  timeZone?: string;
}

export interface GCalAttendee {
  email: string;
  displayName?: string;
  responseStatus?: string;
}

export interface GCalEvent {
  id?: string;
  status?: "confirmed" | "tentative" | "cancelled";
  summary?: string;
  description?: string;
  location?: string;
  start?: GCalDateTime;
  end?: GCalDateTime;
  attendees?: GCalAttendee[];
  updated?: string;
}

export interface GCalCalendarMeta {
  id: string;
  summary?: string;
  timeZone?: string;
}

export interface GCalEventList {
  items: GCalEvent[];
  nextPageToken?: string;
  nextSyncToken?: string;
}

export interface ListEventsParams {
  timeMin?: string;
  timeMax?: string;
  updatedMin?: string;
  pageToken?: string;
  syncToken?: string;
  maxResults?: number;
  showDeleted?: boolean;
}

interface ApiClientOptions {
  accessToken: string;
}

export class GoogleCalendarApiClient {
  private readonly accessToken: string;

  constructor({ accessToken }: ApiClientOptions) {
    if (!accessToken) throw new Error("GoogleCalendarApiClient: accessToken required");
    this.accessToken = accessToken;
  }

  private url(path: string, query?: Record<string, string | number | boolean | undefined>): string {
    const trimmed = path.startsWith("/") ? path : `/${path}`;
    const url = new URL(`${GOOGLE_CALENDAR_API_BASE}${trimmed}`);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined) url.searchParams.set(k, String(v));
      }
    }
    return url.toString();
  }

  private headers(): HeadersInit {
    return {
      Authorization: `Bearer ${this.accessToken}`,
      "User-Agent": APP_USER_AGENT,
      "Content-Type": "application/json",
      Accept: "application/json",
    };
  }

  private async request<T>(
    method: string,
    path: string,
    opts?: { body?: unknown; query?: Record<string, string | number | boolean | undefined> },
  ): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.url(path, opts?.query), {
        method,
        headers: this.headers(),
        body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
        cache: "no-store",
      });
    } catch (err) {
      throw new GoogleCalendarApiError(0, "network_error", String((err as Error).message));
    }

    const text = await res.text();
    if (res.status === 204 || text.length === 0) {
      return undefined as T;
    }

    if (!res.ok) {
      const code =
        res.status === 401
          ? "unauthorized"
          : res.status === 403
            ? "forbidden"
            : res.status === 404
              ? "not_found"
              : res.status === 410
                ? "gone" // sync token expirado — precisa full resync
                : res.status === 429
                  ? "rate_limited"
                  : res.status >= 500
                    ? "upstream_error"
                    : "request_failed";
      throw new GoogleCalendarApiError(res.status, code, text);
    }

    try {
      return JSON.parse(text) as T;
    } catch {
      throw new GoogleCalendarApiError(res.status, "invalid_json", text);
    }
  }

  getCalendar(): Promise<GCalCalendarMeta> {
    return this.request<GCalCalendarMeta>("GET", `/calendars/${PRIMARY_CALENDAR_ID}`);
  }

  listEvents(params: ListEventsParams = {}): Promise<GCalEventList> {
    return this.request<GCalEventList>("GET", `/calendars/${PRIMARY_CALENDAR_ID}/events`, {
      query: {
        timeMin: params.timeMin,
        timeMax: params.timeMax,
        updatedMin: params.updatedMin,
        pageToken: params.pageToken,
        syncToken: params.syncToken,
        maxResults: params.maxResults,
        showDeleted: params.showDeleted,
        singleEvents: true,
        orderBy: params.syncToken ? undefined : "startTime",
      },
    });
  }

  getEvent(eventId: string): Promise<GCalEvent> {
    return this.request<GCalEvent>("GET", `/calendars/${PRIMARY_CALENDAR_ID}/events/${encodeURIComponent(eventId)}`);
  }

  insertEvent(event: GCalEvent): Promise<GCalEvent> {
    return this.request<GCalEvent>("POST", `/calendars/${PRIMARY_CALENDAR_ID}/events`, { body: event });
  }

  updateEvent(eventId: string, event: GCalEvent): Promise<GCalEvent> {
    return this.request<GCalEvent>("PATCH", `/calendars/${PRIMARY_CALENDAR_ID}/events/${encodeURIComponent(eventId)}`, {
      body: event,
    });
  }

  deleteEvent(eventId: string): Promise<void> {
    return this.request<void>("DELETE", `/calendars/${PRIMARY_CALENDAR_ID}/events/${encodeURIComponent(eventId)}`);
  }
}
