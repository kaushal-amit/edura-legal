// Edura SDK quick start. Needs a key with files:write, assist and events:read scopes (Settings → API keys).
//
//   pnpm --filter @edura/sdk build
//   EDURA_API_KEY=edk_live_… EDURA_API_URL=http://localhost:4000/api node packages/sdk/examples/quickstart.mts
//
// Creates a project, uploads a document, waits for ingestion, asks Assist a question (streamed, with citations),
// then lists the workspace events the run produced. Node 24 runs this TypeScript file directly (type stripping).
import { EduraApiError, EduraClient } from '../dist/index.js';

const apiKey = process.env.EDURA_API_KEY;
if (!apiKey) {
  console.error('Set EDURA_API_KEY (and optionally EDURA_API_URL).');
  process.exit(1);
}
const edura = new EduraClient({ apiKey });

try {
  const me = await edura.me();
  console.log(`Signed in as ${me.user.email} in "${me.workspace.name}" (${me.role}); scopes: ${me.apiKey.scopes.join(', ')}`);

  const project = await edura.projects.create({ name: `SDK quick start ${new Date().toISOString().slice(0, 16)}` });
  const [file] = await edura.files.upload(project.id, {
    name: 'services-agreement.txt',
    type: 'text/plain',
    data: 'SERVICES AGREEMENT\n\n1. Term. This Agreement runs for 24 months from the Effective Date.\n\n2. Termination. Either party may terminate for convenience on 30 days written notice.\n',
  });
  console.log(`Uploaded ${file!.name}; waiting for ingestion…`);
  await edura.files.waitUntilReady(file!.id, { timeoutMs: 180_000 });

  const thread = await edura.threads.create({ title: 'Termination rights' });
  process.stdout.write('\nAssist: ');
  for await (const e of edura.threads.stream(thread.id, { content: 'How can either party terminate, and on what notice?', context: { projectIds: [project.id] } })) {
    if (e.type === 'text.delta') process.stdout.write(e.text);
    if (e.type === 'message.done') {
      console.log('\n\nSources:');
      for (const c of e.message.citations) console.log(`  [${c.index}] ${c.fileName ?? c.title} (${c.verification}): "${c.quote.slice(0, 80)}…"`);
    }
    if (e.type === 'error') console.error(`\n${e.error.type}: ${e.error.message}`);
  }

  if (me.apiKey.scopes.includes('events:read')) {
    const page = await edura.events.list({ types: ['file.ready'], limit: 5 });
    console.log(`\nRecent file.ready events: ${page.data.map((ev) => ev.resource.id).join(', ') || 'none yet'}`);
  }
  console.log(`\nRate limit: ${edura.lastRateLimit?.remaining}/${edura.lastRateLimit?.limit} left this minute`);
} catch (err) {
  if (err instanceof EduraApiError) console.error(`Edura API error ${err.status} ${err.type}: ${err.message}`);
  else console.error(err);
  process.exit(1);
}
