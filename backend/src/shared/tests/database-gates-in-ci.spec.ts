import { readdirSync, readFileSync } from 'fs';
import { join, relative, resolve } from 'path';

// A database suite runs only when its gate variable is set, so a gate the CI
// workflow never sets is a suite that silently skips forever. This spec makes
// that a failure that names the variable.
const backendSrc = resolve(__dirname, '../..');
const workflowPath = resolve(backendSrc, '../../.github/workflows/tests.yml');
const backendStep = 'Run all backend tests with recovery database coverage';
const gatePattern = /\b[A-Z][A-Z0-9_]*_TEST_DATABASE_URL\b/g;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name === 'node_modules' ? [] : sourceFiles(path);
    return entry.name.endsWith('.ts') && path !== __filename ? [path] : [];
  });
}

function gatesInSource(): Map<string, string[]> {
  const gates = new Map<string, string[]>();
  for (const file of sourceFiles(backendSrc)) {
    for (const name of new Set(
      readFileSync(file, 'utf8').match(gatePattern) ?? [],
    )) {
      gates.set(name, [...(gates.get(name) ?? []), relative(backendSrc, file)]);
    }
  }
  return gates;
}

function gatesSetInWorkflow(): Set<string> {
  const workflow = readFileSync(workflowPath, 'utf8');
  const start = workflow.indexOf(`- name: ${backendStep}`);
  if (start < 0) throw new Error(`No "${backendStep}" step in ${workflowPath}`);
  const rest = workflow.slice(start + 1);
  const next = rest.search(/\n\s*- name:/);
  const step = next < 0 ? rest : rest.slice(0, next);
  return new Set(
    [
      ...step.matchAll(/^\s+([A-Z][A-Z0-9_]*_TEST_DATABASE_URL):[ \t]*\S/gm),
    ].map((m) => m[1]),
  );
}

describe('Database test gates in CI', () => {
  it('sets every *_TEST_DATABASE_URL gate used in backend/src in the backend test step', () => {
    const gates = gatesInSource();
    const set = gatesSetInWorkflow();
    expect(gates.size).toBeGreaterThan(0);
    const missing = [...gates]
      .filter(([name]) => !set.has(name))
      .map(([name, files]) => `${name} (used in ${files.join(', ')})`)
      .sort();
    expect(missing).toEqual([]);
  });
});
