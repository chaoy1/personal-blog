const { createServer } = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const seeds = require('../../data/seed-posts.json');

// A local HTTP double for PostgREST and Storage; it never contacts a cloud project.
async function createSupabaseFixture() {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite();
  await db.exec(
    'create role anon; create role authenticated; create role service_role bypassrls;' +
      'create schema storage; create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint);',
  );
  await db.exec(await fs.readFile(path.resolve(__dirname, '../../supabase/schema.sql'), 'utf8'));
  for (const post of seeds)
    await db.query(
      'insert into zhishi_posts (slug,title,excerpt,published_on,updated_at,markdown,sections,reading_time) values ($1,$2,$3,$4,$5,$6,$7,$8)',
      [
        post.id,
        post.title,
        post.excerpt,
        post.date,
        post.updatedAt,
        post.markdown,
        JSON.stringify(post.sections),
        post.readingTime,
      ],
    );
  const objects = new Map();
  const tickets = new Map();
  const stats = { writes: 0 };
  let sessionUnavailable = false;
  let beforeWrite;
  let nextReply;
  let omitted;
  let rowLimit = Infinity;
  let truncateTable;
  let skipRevision = false;
  let failWrites = false,
    emptyAck = false,
    failReadback = false,
    base;
  const json = (res, status, data, headers = {}) =>
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(data));
  const server = createServer(async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', '*');
      if (req.method === 'OPTIONS') {
        res.writeHead(204).end();
        return;
      }
      const url = new URL(req.url, base);
      const route = decodeURIComponent(url.pathname);
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      if (route.startsWith('/rest/v1/')) {
        if (req.headers.apikey !== 'fixture-service-key')
          return json(res, 401, { message: 'missing service key' });
        if (route === '/rest/v1/rpc/zhishi_check_login_limit' && req.method === 'POST') {
          const { p_key } = JSON.parse(bytes.toString());
          const result = await db.query('select public.zhishi_check_login_limit($1) as allowed', [p_key]);
          return json(res, 200, result.rows[0].allowed);
        }
        if (route === '/rest/v1/rpc/zhishi_consume_totp') {
          const { p_step } = JSON.parse(bytes);
          return json(res, 200, (await db.query('select zhishi_consume_totp($1) ok', [p_step])).rows[0].ok);
        }
        if (route === '/rest/v1/rpc/zhishi_revision_capacity')
          return json(res, 200, stats.revisionBytes ?? 1024);
        if (route === '/rest/v1/rpc/zhishi_session') {
          if (sessionUnavailable) return json(res, 503, { code: '57000' });
          const { p_hash, p_revoke } = JSON.parse(bytes);
          return json(
            res,
            200,
            (await db.query('select public.zhishi_session($1,$2) as ok', [p_hash, p_revoke])).rows[0].ok,
          );
        }
        if (route === '/rest/v1/rpc/zhishi_read_post') {
          const { p_slug, p_page } = JSON.parse(bytes);
          const { rows } = await db.query('select to_jsonb(p) as post from zhishi_read_post($1,$2) p', [
            p_slug,
            p_page,
          ]);
          const posts = rows.map((r) => r.post);
          if (omitted?.table === 'zhishi_read_post' && posts.length) {
            delete posts[0][omitted.field];
            omitted = undefined;
          }
          if (stats.readSizes) stats.readSizes.push(posts[0]?.html?.length);
          const total = posts.length;
          if (truncateTable === 'zhishi_read_post') {
            posts.length = 0;
            truncateTable = undefined;
          }
          return json(res, 200, posts, { 'Content-Range': (posts.length ? '0-0/' : '*/') + total });
        }
        if (route === '/rest/v1/rpc/zhishi_inventory') {
          const { p_search, p_status, p_order, p_page } = JSON.parse(bytes);
          return json(
            res,
            200,
            (
              await db.query('select public.zhishi_inventory($1,$2,$3,$4) as result', [
                p_search,
                p_status,
                p_order,
                p_page,
              ])
            ).rows[0].result,
          );
        }
        const table = route.slice('/rest/v1/'.length);
        if (
          !['zhishi_posts', 'zhishi_profile', 'zhishi_revisions', 'zhishi_revision_metadata'].includes(table)
        )
          return json(res, 404, { message: 'missing table' });
        const where = [];
        const parameters = [];
        for (const [key, value] of url.searchParams) {
          if (['slug', 'id', 'updated_at', 'target'].includes(key) && value.startsWith('eq.')) {
            parameters.push(value.slice(3));
            where.push(key + '=$' + parameters.length);
          }
          if (key === 'id' && value.startsWith('lt.')) {
            parameters.push(value.slice(3));
            where.push('id < $' + parameters.length);
          }
          if (key === 'updated_at' && value.startsWith('gte.')) {
            parameters.push(value.slice(4));
            where.push('updated_at >= $' + parameters.length);
          }
          if (key === 'archived_at' && value === 'is.null') where.push('archived_at is null');
          if (key === 'archived_at' && value.startsWith('not.is.')) where.push('archived_at is not null');
        }
        const clause = where.length ? ' where ' + where.join(' and ') : '';
        if (req.method === 'GET') {
          if (failReadback && !emptyAck && table === 'zhishi_posts') {
            failReadback = false;
            return json(res, 400, { message: 'readback unavailable', code: 'fixture' });
          }
          const total = (await db.query('select count(*)::int as count from ' + table + clause, parameters))
            .rows[0].count;
          const selection = url.searchParams.get('select') ?? '*';
          if (!/^(\*|[a-z_,]+)$/.test(selection)) return json(res, 400, { message: 'bad columns' });
          let sql = 'select ' + selection + ' from ' + table + clause;
          const order = url.searchParams.get('order');
          if (order) {
            sql +=
              ' order by ' +
              order
                .split(',')
                .map((value) => value.split('.')[0] + (value.includes('.desc') ? ' desc nulls last' : ' asc'))
                .join(',');
          }
          const offset = Number(url.searchParams.get('offset') ?? 0),
            limit = Math.min(rowLimit, Number(url.searchParams.get('limit') ?? 1000));
          if (offset > total) return json(res, 416, { code: 'PGRST103' });
          sql += ' limit ' + limit + ' offset ' + offset;
          const rows = (await db.query(sql, parameters)).rows;
          if (table === truncateTable) {
            rows.length = 0;
            truncateTable = undefined;
          }
          if (skipRevision && table === 'zhishi_revisions' && rows.length > 1) {
            rows.splice(1, 1);
            skipRevision = false;
          }
          if (omitted?.table === table && rows.length && Object.hasOwn(rows[0], omitted.field)) {
            delete rows[0][omitted.field];
            omitted = undefined;
          }
          for (const row of rows)
            if (row.published_on instanceof Date)
              row.published_on = row.published_on.toISOString().slice(0, 10);
          const headers = {
            'Content-Range': offset + '-' + Math.max(offset, offset + rows.length - 1) + '/' + total,
          };
          return json(res, 200, rows, headers);
        }
        if (failWrites) return json(res, 503, { message: 'fixture unavailable', code: '57000' });
        const body = JSON.parse(bytes.toString());
        const values = Object.values(body);
        const keys = Object.keys(body);
        if (!keys.every((key) => /^[a-z_]+$/.test(key))) return json(res, 400, {});
        if (beforeWrite) await beforeWrite(body);
        let result;
        if (req.method === 'POST')
          result = await db.query(
            'insert into ' +
              table +
              ' (' +
              keys.join(',') +
              ') values (' +
              values.map((_, i) => '$' + (i + 1)).join(',') +
              ') returning *',
            values,
          );
        else if (req.method === 'PATCH') {
          const set = keys.map((key, i) => key + '=$' + (i + 1)).join(',');
          const condition = where
            .map((part) => part.replace(/\$(\d+)/g, (_, n) => '$' + (Number(n) + values.length)))
            .join(' and ');
          result = await db.query(
            'update ' + table + ' set ' + set + (condition ? ' where ' + condition : '') + ' returning *',
            [...values, ...parameters],
          );
        } else return json(res, 405, {});
        stats.writes++;
        if (nextReply !== undefined) {
          const reply = nextReply;
          nextReply = undefined;
          if (reply === 'truncated-json')
            return res.writeHead(200, { 'Content-Type': 'application/json' }).end('[{"write_id":');
          return json(res, 200, reply);
        }
        if (emptyAck) {
          emptyAck = false;
          return res.writeHead(201).end();
        }
        return json(res, 200, result.rows);
      }
      const signed = '/storage/v1/object/upload/sign/';
      if (route.startsWith(signed)) {
        const key = route.slice(signed.length);
        if (req.method === 'POST') {
          const token = crypto.randomUUID();
          tickets.set(key, token);
          return json(res, 200, { url: '/object/upload/sign/' + key + '?token=' + token });
        }
        if (req.method === 'PUT') {
          if (tickets.get(key) !== url.searchParams.get('token') || objects.has(key))
            return json(res, 403, { message: 'bad token' });
          objects.set(key, { bytes, type: 'text/markdown' });
          return json(res, 200, { Key: key });
        }
      }
      if (route.startsWith('/storage/v1/object/')) {
        const tail = route.slice('/storage/v1/object/'.length);
        if (req.method === 'DELETE') {
          const { prefixes } = JSON.parse(bytes.toString());
          for (const key of prefixes) objects.delete(tail + '/' + key);
          return json(res, 200, []);
        }
        const key = tail.replace(/^(authenticated|public)\//, '');
        if (req.method === 'POST') {
          objects.set(key, { bytes, type: req.headers['content-type'] });
          return json(res, 200, { Key: key });
        }
        const object = objects.get(key);
        if (!object) return json(res, 404, { message: 'missing object' });
        res.writeHead(200, { 'Content-Type': object.type });
        return res.end(object.bytes);
      }
      return json(res, 404, {});
    } catch (error) {
      return json(res, 500, { message: error.message, code: error.code ?? 'XX000' });
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  return {
    url: base,
    db,
    objects,
    stats,
    setRowLimit: (limit) => {
      rowLimit = limit;
    },
    truncateNextRead: (table) => {
      truncateTable = table;
    },
    skipNextRevision: () => {
      skipRevision = true;
    },
    omitNextField: (table, field) => {
      omitted = { table, field };
    },
    setSessionUnavailable: (value) => {
      sessionUnavailable = value;
    },
    setBeforeWrite: (fn) => {
      beforeWrite = fn;
    },
    nextWriteReply: (value) => {
      nextReply = value;
    },
    omitNextWriteResponse: (failCheck = false) => {
      failReadback = failCheck;
      emptyAck = true;
    },
    setFailWrites: (value) => {
      failWrites = value;
    },
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      await db.close();
    },
  };
}
module.exports = { createSupabaseFixture };
