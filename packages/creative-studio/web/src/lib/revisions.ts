// Versions of a sent message (the same rule as `libexec/creative_studio_revisions.py`).
//
// Editing never rewrites a message. The edited text is stored as a new user message whose `meta.revision` names the message it
// replaces. The conversation the reader sees is the current version: a revision takes the place of the visible member of its
// group, and everything that followed that member stays, unchanged, in the earlier version. Earlier versions keep their own
// answers, jobs and files and can be opened with the version switch.
import type { Msg } from './core';

export type Revision = { group: string; n: number; replaces: string };
export type VersionInfo = { group: string; position: number; total: number; ids: string[] };
export type JobRef = { kind: string; id: string };

const JOB_KINDS = new Set(['image', 'research', 'chat-task', 'story-job', 'production-job']);
const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{32}$/u.test(value);

export function revisionOf(message: Msg): Revision | undefined {
  const value = message.meta?.revision as Partial<Revision> | undefined;
  return value && typeof value.group === 'string' && typeof value.replaces === 'string' && Number.isInteger(value.n)
    ? value as Revision : undefined;
}
export const groupOf = (message: Msg) => revisionOf(message)?.group ?? message.id;
/** The versions of one message in the order they were made. */
export const versionsOf = (all: Msg[], group: string) => all.filter(m => m.role === 'user' && groupOf(m) === group);

/** The current version: a revision replaces the visible member of its group and everything after it. */
export function currentVersion(all: Msg[]): Msg[] {
  const shown: Msg[] = [];
  for (const message of all) {
    const revision = revisionOf(message);
    if (revision) {
      const at = shown.findIndex(other => groupOf(other) === revision.group);
      if (at >= 0) shown.length = at;
    }
    shown.push(message);
  }
  return shown;
}

/** What the transcript shows. `viewing` maps a group to the (1-based) version the reader opened; no entry shows the current one. */
function shownWith(all: Msg[], viewing: ReadonlyMap<string, number>): Msg[] {
  const shown = currentVersion(all);
  const at = shown.findIndex(message => {
    const chosen = viewing.get(groupOf(message));
    return message.role === 'user' && chosen !== undefined && chosen < versionsOf(all, groupOf(message)).length;
  });
  if (at < 0) return shown;
  const group = groupOf(shown[at]!);
  const versions = versionsOf(all, group);
  const chosen = viewing.get(group)!;
  const from = all.indexOf(versions[chosen - 1]!);
  const to = chosen < versions.length ? all.indexOf(versions[chosen]!) : all.length;
  return [...shown.slice(0, at), ...shownWith(all.slice(from, to), viewing)];
}

export function transcriptOf(all: Msg[], viewing: ReadonlyMap<string, number>) {
  const list = shownWith(all, viewing);
  const versions = new Map<string, VersionInfo>();
  for (const message of list) {
    if (message.role !== 'user') continue;
    const group = groupOf(message);
    const members = versionsOf(all, group);
    if (members.length > 1) versions.set(message.id, { group, position: members.indexOf(message) + 1, total: members.length, ids: members.map(m => m.id) });
  }
  return { list, versions };
}

/** Jobs started by the messages of a list (job cards of the answers). */
export function jobsIn(list: Msg[]): JobRef[] {
  const found: JobRef[] = [];
  for (const message of list) {
    const kind = String(message.meta?.kind ?? '');
    const id = message.meta?.job_id;
    if (JOB_KINDS.has(kind) && validId(id) && !found.some(job => job.id === id)) found.push({ kind, id });
  }
  return found;
}

/** The jobs that move into an earlier version when `id` is replaced: its own answers and everything after it. */
export const jobsFrom = (current: Msg[], id: string) => jobsIn(current.slice(Math.max(0, current.findIndex(m => m.id === id))));

/** The jobs of the earlier versions of a message. */
export function earlierJobs(all: Msg[], group: string): JobRef[] {
  const versions = versionsOf(all, group);
  return versions.slice(0, -1).flatMap((version, index) =>
    jobsIn(all.slice(all.indexOf(version), all.indexOf(versions[index + 1]!))));
}

/** The revision a new version of `id` will carry, for the message that is shown before the backend has stored it. */
export function nextRevision(all: Msg[], id: string): Revision | undefined {
  const target = all.find(m => m.id === id && m.role === 'user');
  if (!target) return undefined;
  const group = groupOf(target);
  return { group, n: versionsOf(all, group).length + 1, replaces: id };
}
