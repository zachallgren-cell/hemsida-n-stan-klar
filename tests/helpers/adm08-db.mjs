import { planningDatabase } from './planning-db.mjs';
import { readFile, readdir } from 'node:fs/promises';
export async function setup() {
  const c = await planningDatabase(),
    dir = new URL('../../supabase/migrations/', import.meta.url);
  for (const file of (await readdir(dir)).filter((f) => f.includes('adm08')).sort()) {
    const sql = await readFile(new URL(file, dir), 'utf8');
    try {
      await c.db.exec(sql);
    } catch (e) {
      console.error(file, e.message, e.position, sql.slice(e.position - 80, +e.position + 80));
      throw Error(e.message);
    }
  }
  c.call = (role, action = 'read', p = {}) =>
    c[role](() => c.rpc('adm08', [action, { key: crypto.randomUUID(), ...p }]));
  return c;
}
