import { sendMatterDueReminders, syncMatterAgentTasks } from '@edura/ai';

// Phase 2 — owned by the Matters agent (due-date reminders, agent-task completion sync).
// No queue consumer.
// tick(): called about once a minute by main.ts (under a Redis lock, so only one worker runs it).

export async function tick(now: Date): Promise<void> {
  // 1. Agent tasks whose run finished → in_review / done / blocked (+ notifications).
  await syncMatterAgentTasks();
  // 2. One reminder per task, the day before it is due.
  await sendMatterDueReminders(now);
}
