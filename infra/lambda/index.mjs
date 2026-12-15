/* ============================================================
 * livestream-score-api — one DynamoDB item per match.
 *
 *   GET  /score/{match}   public (cached 1 s by CloudFront)
 *   POST /score/{match}   needs X-Api-Key; body is an INTENT:
 *     {"action":"add","team":"home","delta":1}   atomic, safe concurrently;
 *         team is home/away (racks) or homeWins/awayWins (team match score)
 *     {"action":"set","homeName":"…","info":"9-ball · Race to 7"}   any subset
 *     {"action":"reset"}                         racks 0–0, everything else kept
 *     {"action":"check"}                         validates the key, no write
 *
 * Every write bumps `version`, so clients can ignore stale cached responses.
 * No bundled deps: the AWS SDK comes from the runtime and is imported lazily,
 * which keeps the rest testable (and usable by infra/dev-server.mjs).
 *
 * Env: TABLE_NAME, API_TOKEN, ORIGIN_SECRET
 * ============================================================ */

const MATCH_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const TEXT_MAX = { homeName: 40, awayName: 40, homeClub: 40, awayClub: 40, info: 40 };
const SCORES = ['home', 'away', 'homeWins', 'awayWins'];
const MAX_SCORE = 9999;

export function json(status, body, cacheControl = 'no-store') {
  return {
    statusCode: status,
    headers: { 'content-type': 'application/json', 'cache-control': cacheControl },
    body: JSON.stringify(body),
  };
}

function header(headers, name) {
  for (const k of Object.keys(headers || {})) if (k.toLowerCase() === name) return headers[k];
  return undefined;
}

// "/live/api/score/main" -> "main"; null when it isn't a score path.
export function matchFromPath(rawPath) {
  const m = /(?:^|\/api)\/score\/([^/]+)\/?$/.exec(rawPath || '');
  return m && MATCH_RE.test(m[1]) ? m[1] : null;
}

// Turn an intent into a storage-neutral change: {add, set, min} or {error}.
export function parseIntent(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { error: 'body must be a JSON object' };
  if (obj.action === 'add') {
    if (!SCORES.includes(obj.team)) return { error: `team must be one of ${SCORES.join(', ')}` };
    if (!Number.isInteger(obj.delta) || obj.delta === 0 || Math.abs(obj.delta) > 99) {
      return { error: 'delta must be a non-zero integer, at most 99' };
    }
    const change = { add: { [obj.team]: obj.delta }, set: {} };
    if (obj.delta < 0) change.min = { field: obj.team, value: -obj.delta }; // never below 0
    return change;
  }
  if (obj.action === 'reset') return { add: {}, set: { home: 0, away: 0 } };
  if (obj.action === 'set') {
    const set = {};
    for (const f of SCORES) {
      if (obj[f] === undefined) continue;
      if (!Number.isInteger(obj[f]) || obj[f] < 0 || obj[f] > MAX_SCORE) return { error: `${f} must be an integer 0–${MAX_SCORE}` };
      set[f] = obj[f];
    }
    for (const f of Object.keys(TEXT_MAX)) {
      if (obj[f] === undefined) continue;
      if (typeof obj[f] !== 'string') return { error: `${f} must be text` };
      set[f] = obj[f].trim().slice(0, TEXT_MAX[f]);
    }
    if (!Object.keys(set).length) return { error: 'nothing to set' };
    return { add: {}, set };
  }
  return { error: 'action must be add, set, reset or check' };
}

// Change -> DynamoDB UpdateItem parameters (names are aliased: no reserved-word clashes).
export function toUpdateParams(table, match, change, now) {
  const names = {}, values = {}, sets = [], adds = [];
  for (const [f, v] of Object.entries({ ...change.set, updatedAt: now })) {
    names['#' + f] = f; values[':' + f] = v; sets.push(`#${f} = :${f}`);
  }
  for (const [f, v] of Object.entries({ ...change.add, version: 1 })) {
    names['#' + f] = f; values[':' + f] = v; adds.push(`#${f} :${f}`);
  }
  const params = {
    TableName: table,
    Key: { pk: match },
    UpdateExpression: `SET ${sets.join(', ')} ADD ${adds.join(', ')}`,
    ExpressionAttributeNames: names,
    ExpressionAttributeValues: values,
    ReturnValues: 'ALL_NEW',
  };
  if (change.min) {
    params.ConditionExpression = `#${change.min.field} >= :min`;
    values[':min'] = change.min.value;
  }
  return params;
}

export function publicState(match, item) {
  const i = item || {};
  return {
    match,
    home: i.home || 0, away: i.away || 0,
    homeWins: i.homeWins || 0, awayWins: i.awayWins || 0,
    homeName: i.homeName || 'Player 1', awayName: i.awayName || 'Player 2',
    homeClub: i.homeClub || '', awayClub: i.awayClub || '',
    info: i.info || '',
    version: i.version || 0, updatedAt: i.updatedAt || null,
  };
}

// store: { get(match) -> item|undefined, update(match, change) -> item|null (null = would go below 0) }
export function makeHandler(store, env) {
  return async function (event) {
    // Fail closed: API Gateway is public, so an unset secret must not mean "open".
    if (!env.ORIGIN_SECRET || header(event?.headers, 'x-origin-secret') !== env.ORIGIN_SECRET) {
      return json(403, { error: 'forbidden' });
    }
    const method = event?.requestContext?.http?.method || 'GET';
    const match = matchFromPath(event?.rawPath);
    if (!match) return json(404, { error: 'not found' });

    try {
      if (method === 'GET' || method === 'HEAD') {
        return json(200, publicState(match, await store.get(match)), 'public, max-age=1');
      }
      if (method !== 'POST') return json(405, { error: 'method not allowed' });

      if (!env.API_TOKEN || header(event.headers, 'x-api-key') !== env.API_TOKEN) {
        return json(401, { error: 'unauthorized' });
      }
      const body = parseBody(event);
      if (body?.action === 'check') return json(200, publicState(match, await store.get(match)));
      const change = parseIntent(body);
      if (change.error) return json(400, { error: change.error });
      const item = await store.update(match, change);
      if (!item) return json(409, { error: 'score cannot go below 0' });
      return json(200, publicState(match, item));
    } catch (err) {
      console.error('handler error', err);
      return json(500, { error: 'internal error' });
    }
  };
}

function parseBody(event) {
  let body = event.body;
  if (body == null) return null;
  if (event.isBase64Encoded) body = Buffer.from(body, 'base64').toString('utf8');
  try { return JSON.parse(body); } catch (e) { return null; }
}

async function dynamoStore(table) {
  const { DynamoDBClient } = await import('@aws-sdk/client-dynamodb');
  const { DynamoDBDocumentClient, GetCommand, UpdateCommand } = await import('@aws-sdk/lib-dynamodb');
  const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}));
  return {
    async get(match) {
      return (await doc.send(new GetCommand({ TableName: table, Key: { pk: match }, ConsistentRead: true }))).Item;
    },
    async update(match, change) {
      try {
        return (await doc.send(new UpdateCommand(toUpdateParams(table, match, change, new Date().toISOString())))).Attributes;
      } catch (err) {
        if (err.name === 'ConditionalCheckFailedException') return null;
        throw err;
      }
    },
  };
}

let _handler; // reused across warm invocations
export async function handler(event) {
  _handler ||= makeHandler(await dynamoStore(process.env.TABLE_NAME), process.env);
  return _handler(event);
}
