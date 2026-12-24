import { ExplorePage } from '@grafana/plugin-e2e';

// The parts of the /api/ds/query response body that the specs read.

export interface FrameField {
  name: string;
  type?: string;
  typeInfo?: {
    frame?: string;
    nullable?: boolean;
  };
}

export interface Frame {
  schema?: {
    fields?: FrameField[];
  };
  data?: {
    values?: unknown[][];
  };
}

export interface QueryDataBody {
  results?: Record<string, { frames?: Frame[] } | undefined>;
}

/**
 * Start waiting for an OK /api/ds/query response with frames for refId. Call
 * before the action that runs the query, await responsePromise after it, then
 * read the body with getBody().
 */
export async function waitForQueryDataResponseWithBody(explorePage: ExplorePage, refId = 'A') {
  let body: QueryDataBody | null = null;
  const responsePromise = explorePage
    .waitForQueryDataResponseWithBody<QueryDataBody>(
      (response, parsedBody) => response.ok() && Array.isArray(parsedBody?.results?.[refId]?.frames)
    )
    .then((result) => {
      body = result.body;
      return result.response;
    });
  return { responsePromise, getBody: (): QueryDataBody | null => body };
}

/** The frames for refId, or [] when the body has none. */
export function frames(body: QueryDataBody | null, refId = 'A'): Frame[] {
  return body?.results?.[refId]?.frames ?? [];
}

/** The first frame's column-major values, or [] when absent. */
export function frameValues(body: QueryDataBody | null, refId = 'A'): unknown[][] {
  return frames(body, refId)[0]?.data?.values ?? [];
}

/** The first frame's schema fields, or [] when absent. */
export function frameFields(body: QueryDataBody | null, refId = 'A'): FrameField[] {
  return frames(body, refId)[0]?.schema?.fields ?? [];
}

/** Row count of the first frame. ClickHouse returns one values array per column. */
export function rowCount(body: QueryDataBody | null, refId = 'A'): number {
  const values = frameValues(body, refId)[0];
  return Array.isArray(values) ? values.length : 0;
}
