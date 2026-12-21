import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Regression guard for the v1.1.4 startup crash:
 * electron-updater is CommonJS and exposes `autoUpdater` via an exports
 * getter that Node's ESM loader cannot statically detect. A named import
 * (`import { autoUpdater } from 'electron-updater'`) therefore throws
 * "does not provide an export named 'autoUpdater'" when the packaged
 * main process loads, and the app never opens. The updater must be
 * default-imported and destructured instead.
 */
describe('app-updater electron-updater import shape', () => {
  const source = readFileSync(
    path.resolve(process.cwd(), 'src/desktop/app-updater.ts'),
    'utf8',
  );

  it('does not use a named value import from electron-updater', () => {
    const namedValueImport =
      /import\s*\{(?![^}]*\btype\b)[^}]*\}\s*from\s*['"]electron-updater['"]/;
    expect(source).not.toMatch(namedValueImport);
    expect(source).not.toMatch(
      /import\s*\{\s*autoUpdater\s*\}\s*from\s*['"]electron-updater['"]/,
    );
  });

  it('default-imports electron-updater and destructures autoUpdater', () => {
    expect(source).toMatch(
      /import\s+\w+\s+from\s*['"]electron-updater['"]/,
    );
    expect(source).toMatch(/const\s*\{\s*autoUpdater\s*\}\s*=/);
  });

  it('guards updater initialisation so failure cannot crash startup', () => {
    expect(source).toMatch(/try\s*\{[\s\S]*const\s*\{\s*autoUpdater\s*\}/);
    expect(source).toMatch(/catch\s*\(err\)\s*\{[\s\S]*auto-update disabled/);
  });

  it('electron-updater loads via default import without named-export error', async () => {
    // Loading the module itself must not throw. We deliberately do not
    // access `.autoUpdater` here: outside Electron that getter throws,
    // which is exactly why app-updater.ts only destructures it inside
    // the packaged-only, try/catch-guarded start().
    const mod = (await import('electron-updater')) as {
      default?: unknown;
    };
    expect(mod.default).toBeTypeOf('object');
  });
});
