// Can this Node run Devnotes? Shared by the plugin's launcher and the `devnotes` command. Not compiled,
// and kept to syntax and imports that very old Node versions can load: they are who it is for.

/** Search needs Node's built-in SQLite, compiled with FTS5. */
export async function hasFts5() {
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(':memory:');
    try { db.exec('CREATE VIRTUAL TABLE t USING fts5(x)'); return true; } finally { db.close(); }
  } catch (e) {
    return false;
  }
}

/** A sentence saying what's wrong with this Node, or null if it will do. */
export function nodeProblem(version, fts5, execPath) {
  if (fts5) return null;
  return `Devnotes needs Node 22.16 or newer (not 23), with SQLite's FTS5 search built in. ${execPath} is ${version}` +
    ' and doesn\'t have it. Install a current Node from nodejs.org, nvm or fnm.';
}

/** Node 22 warns on every start that its SQLite is experimental; drop that one line. */
export function quietSqliteWarning() {
  const emit = process.emitWarning;
  process.emitWarning = function (warning, type) {
    if (type === 'ExperimentalWarning' && /SQLite/i.test(String(warning))) return;
    emit.apply(process, arguments);
  };
}
