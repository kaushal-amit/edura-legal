// Phase 11 — B3: test helpers for preview features (terms accepted once per workspace) and optional AI services.
import { expect } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Agent = any;

/** Accepts the current preview terms (as an owner or admin) and switches the given preview features on workspace-wide. */
export async function enablePreview(admin: Agent, keys: string[]): Promise<void> {
  const terms = await admin.get('/api/preview/terms');
  expect(terms.status).toBe(200);
  if (!terms.body.accepted) expect((await admin.post('/api/preview/terms/accept').send({ version: terms.body.version, confirm: true })).status).toBe(200);
  const r = await admin.put('/api/admin/features').send({ features: keys.map((key) => ({ key, enabled: true, scope: 'workspace', groupIds: [] })) });
  expect(r.status).toBe(200);
}

/** Accepts an optional AI service's current data-handling disclosure (which also switches it on). */
export async function acceptAiService(admin: Agent, id: string): Promise<void> {
  const list = await admin.get('/api/ai-services');
  expect(list.status).toBe(200);
  const svc = list.body.find((s: { id: string }) => s.id === id);
  expect((await admin.post(`/api/ai-services/${id}/accept`).send({ version: svc.version, confirm: true })).status).toBe(200);
}
