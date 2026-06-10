import path from 'path';
import { fileURLToPath } from 'url';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyCookie from '@fastify/cookie';
import fastifySession from '@fastify/session';
import { ConfidentialClientApplication } from '@azure/msal-node';
import dotenv from 'dotenv';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = parseInt(process.env.PORT, 10) || 3000;

const required = ['CLIENT_ID', 'CLIENT_SECRET', 'TENANT_ID'];
for (const key of required) {
  if (!process.env[key]) {
    console.error(`Missing required env var: ${key}`);
    console.error('Copy .env.example to .env and fill in your values.');
    process.exit(1);
  }
}

// ---- MSAL confidential client ----
const cca = new ConfidentialClientApplication({
  auth: {
    clientId: process.env.CLIENT_ID,
    authority: `https://login.microsoftonline.com/${process.env.TENANT_ID}`,
    clientSecret: process.env.CLIENT_SECRET,
  },
});

const REDIRECT_URI = `http://localhost:${PORT}/callback`;
const SCOPES = ['User.Read.All', 'Directory.Read.All', 'ProfilePhoto.Read.All'];

// ---- In-memory org chart cache ----
let orgCache = { data: null, timestamp: 0 };
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

// ---- Fastify ----
const app = Fastify({ logger: true });

await app.register(fastifyCookie);
await app.register(fastifySession, {
  secret: process.env.SESSION_SECRET || 'change-me-to-a-long-random-string-in-production',
  cookie: { secure: false, httpOnly: true, sameSite: 'lax' },
  maxAge: 24 * 60 * 60 * 1000,
});

await app.register(fastifyStatic, {
  root: path.join(__dirname, 'public'),
});

// ─── Auth routes ──────────────────────────────────────────────────

app.get('/login', async (_req, reply) => {
  const authUrl = await cca.getAuthCodeUrl({
    scopes: SCOPES,
    redirectUri: REDIRECT_URI,
  });
  reply.redirect(authUrl);
});

app.get('/callback', async (req, reply) => {
  try {
    const result = await cca.acquireTokenByCode({
      code: req.query.code,
      scopes: SCOPES,
      redirectUri: REDIRECT_URI,
    });
    req.session.token = result.accessToken;
    req.session.account = result.account;
    orgCache = { data: null, timestamp: 0 };
    await req.session.save();
    reply.redirect('/');
  } catch (err) {
    req.log.error(err);
    reply.redirect('/?error=auth_failed');
  }
});

app.get('/logout', async (req, reply) => {
  req.session.destroy();
  reply.redirect('/');
});

// ─── API routes ──────────────────────────────────────────────────

app.get('/api/me', async (req) => {
  if (!req.session.account) return { authenticated: false };
  return {
    authenticated: true,
    name: req.session.account.name,
    username: req.session.account.username,
  };
});

app.get('/api/orgchart', async (req, reply) => {
  if (!req.session.token) {
    return reply.status(401).send({ error: 'Not authenticated' });
  }

  if (orgCache.data && Date.now() - orgCache.timestamp < CACHE_TTL) {
    return orgCache.data;
  }

  try {
    const data = await fetchOrgData(req.session.token);
    orgCache = { data, timestamp: Date.now() };
    return data;
  } catch (err) {
    req.log.error(err);
    // Token might be expired – try silent refresh
    try {
      const result = await cca.acquireTokenSilent({
        scopes: SCOPES,
        account: req.session.account,
      });
      req.session.token = result.accessToken;
      await req.session.save();
      const data = await fetchOrgData(req.session.token);
      orgCache = { data, timestamp: Date.now() };
      return data;
    } catch (refreshErr) {
      req.log.error(refreshErr);
      req.session.destroy();
      return reply.status(401).send({ error: 'Session expired. Please re-authenticate.' });
    }
  }
});

app.get('/api/photo/:userId', async (req, reply) => {
  if (!req.session.token) {
    return reply.status(401).send({ error: 'Not authenticated' });
  }
  try {
    const res = await fetch(
      `https://graph.microsoft.com/v1.0/users/${req.params.userId}/photo/\$value`,
      { headers: { Authorization: `Bearer ${req.session.token}` } }
    );
    if (!res.ok) return reply.status(404).send({ error: 'No photo' });
    const buffer = await res.arrayBuffer();
    reply.header('Content-Type', 'image/jpeg');
    reply.header('Cache-Control', 'max-age=3600');
    return reply.send(Buffer.from(buffer));
  } catch (err) {
    req.log.error(err);
    return reply.status(500).send({ error: 'Photo fetch failed' });
  }
});

// ─── Start ──────────────────────────────────────────────────────

app.listen({ port: PORT, host: '0.0.0.0' }, (err) => {
  if (err) {
    app.log.error(err);
    process.exit(1);
  }
});

// ─── Helpers ─────────────────────────────────────────────────────

async function fetchOrgData(token) {
  let users = await fetchAllUsers(token);
  users = users.filter((u) => u.assignedLicenses && u.assignedLicenses.length > 0);
  const managerMap = await fetchManagers(token, users.map((u) => u.id));
  return buildTree(users, managerMap);
}

async function fetchAllUsers(token) {
  let users = [];
  let url =
    `https://graph.microsoft.com/v1.0/users?$filter=accountEnabled eq true and userType eq 'Member'&$select=id,displayName,jobTitle,department,userPrincipalName,assignedLicenses&$top=999&$count=true`;

  while (url) {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, ConsistencyLevel: 'eventual' },
    });
    if (!res.ok) throw new Error(`Graph API error ${res.status}`);
    const body = await res.json();
    users = users.concat(body.value);
    url = body['@odata.nextLink'] || null;
  }
  return users;
}

async function fetchManagers(token, userIds) {
  const results = {};
  for (let i = 0; i < userIds.length; i += 20) {
    const batch = userIds.slice(i, i + 20);
    const requests = batch.map((id) => ({
      id,
      method: 'GET',
      url: `/users/${id}/manager`,
    }));

    const res = await fetch('https://graph.microsoft.com/v1.0/$batch', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ requests }),
    });
    if (!res.ok) throw new Error(`Batch error ${res.status}`);
    const body = await res.json();

    for (const resp of body.responses) {
      results[resp.id] = resp.status === 200 && resp.body ? resp.body.id : null;
    }
  }
  return results;
}

function buildTree(users, managerMap) {
  const userMap = {};
  users.forEach((u) => (userMap[u.id] = u));

  const childrenMap = {};
  users.forEach((u) => (childrenMap[u.id] = []));

  const assigned = new Set();
  for (const user of users) {
    const mgrId = managerMap[user.id];
    if (mgrId && userMap[mgrId] && mgrId !== user.id) {
      childrenMap[mgrId].push(user.id);
      assigned.add(user.id);
    }
  }

  const roots = [];
  for (const user of users) {
    const mgrId = managerMap[user.id];
    const hasManager = mgrId && userMap[mgrId] && mgrId !== user.id && childrenMap[mgrId];
    if (!hasManager || !assigned.has(user.id)) {
      if (!roots.includes(user.id)) roots.push(user.id);
    }
  }

  // Assign any remaining users (e.g. cycles) to roots
  for (const user of users) {
    if (!assigned.has(user.id) && !roots.includes(user.id)) {
      roots.push(user.id);
      assigned.add(user.id);
    }
  }

  // If multiple roots exist and one has "CEO" in their title,
  // make that person the single root with others attached
  if (roots.length > 1) {
    const ceoId = roots.find((id) => {
      const u = userMap[id];
      return u && u.jobTitle && /ceo|chief\s*executive/i.test(u.jobTitle);
    });
    if (ceoId) {
      for (const id of roots) {
        if (id !== ceoId && !childrenMap[ceoId].includes(id)) {
          childrenMap[ceoId].push(id);
        }
      }
      roots.length = 0;
      roots.push(ceoId);
    }
  }

  function makeNode(id) {
    const user = userMap[id];
    if (!user) return null;
    const childIds = childrenMap[id] || [];
    const children = childIds.map((cid) => makeNode(cid)).filter(Boolean);
    return {
      id: user.id,
      name: user.displayName || 'Unknown',
      jobTitle: user.jobTitle || '',
      department: user.department || '',
      email: user.userPrincipalName || '',
      children: children.length > 0 ? children : undefined,
    };
  }

  const trees = roots.map((id) => makeNode(id)).filter(Boolean);

  if (trees.length === 1) return trees[0];
  return {
    id: '__root__',
    name: 'Organization',
    jobTitle: '',
    department: '',
    email: '',
    children: trees,
  };
}
